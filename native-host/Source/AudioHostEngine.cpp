#include "AudioHostEngine.h"

#include <algorithm>
#include <cmath>
#include <set>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

namespace hexa {

namespace {

std::vector<std::string> enumerateInstalledAsioDrivers() {
    std::vector<std::string> drivers;
#if defined(_WIN32)
    HKEY hKey = nullptr;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\ASIO", 0, KEY_READ | KEY_WOW64_64KEY, &hKey) == ERROR_SUCCESS) {
        DWORD index = 0;
        wchar_t nameBuf[256];
        DWORD nameLen = 256;
        while (RegEnumKeyExW(hKey, index, nameBuf, &nameLen, nullptr, nullptr, nullptr, nullptr) == ERROR_SUCCESS) {
            const juce::String jName(nameBuf, static_cast<size_t>(nameLen));
            const std::string sName = jName.toStdString();
            if (!sName.empty()) {
                drivers.push_back(sName);
            }
            index++;
            nameLen = 256;
        }
        RegCloseKey(hKey);
    }
    std::sort(drivers.begin(), drivers.end());
    drivers.erase(std::unique(drivers.begin(), drivers.end()), drivers.end());
#endif
    return drivers;
}

} // namespace

// ============================================================================
// PluginEditorWindow (Native VST3 / VST2 / AU Window on JUCE Message Thread)
// ============================================================================
PluginEditorWindow::PluginEditorWindow(const juce::String& title,
                                       juce::AudioProcessorEditor* editor,
                                       std::function<void()> onClosed)
    : juce::DocumentWindow(title,
                           juce::Colour(0xff14171c),
                           juce::DocumentWindow::minimiseButton | juce::DocumentWindow::closeButton),
      onClosed_(std::move(onClosed)) {
    setUsingNativeTitleBar(true);
    setContentOwned(editor, true);
    setResizable(editor != nullptr && editor->isResizable(), false);
    centreWithSize(getWidth(), getHeight());
    setVisible(true);
    setAlwaysOnTop(true);
    toFront(true);
    juce::Component::SafePointer<PluginEditorWindow> safeThis(this);
    juce::Timer::callAfterDelay(150, [safeThis]() {
        if (safeThis != nullptr) {
            safeThis->setAlwaysOnTop(false);
            safeThis->toFront(true);
        }
    });
}

PluginEditorWindow::~PluginEditorWindow() {
    clearContentComponent();
}

void PluginEditorWindow::closeButtonPressed() {
    setVisible(false);
    if (onClosed_) {
        onClosed_();
    }
}

// ============================================================================
// AudioHostEngine
// ============================================================================
AudioHostEngine::AudioHostEngine() {
    formatManager_.addDefaultFormats();
}

AudioHostEngine::~AudioHostEngine() {
    shutdown();
}

bool AudioHostEngine::initializeAudio(std::string& errorOut) {
    (void)errorOut;
    std::lock_guard<std::mutex> lock(engineMutex_);
    if (audioInitialized_) return true;

    // Plugin DSP runs synchronously on the host IPC path synced to Hexa's Web Audio clock,
    // never concurrently on a hardware audio thread. Avoid probing/closing WASAPI at startup so
    // it never collides with Web Audio's output stream; device enumeration runs on demand.
    sampleRate_ = 48000.0;
    blockSize_ = 256;
    audioInitialized_ = true;
    return true;
}

void AudioHostEngine::shutdown() {
    std::map<int, std::shared_ptr<HostedPluginEntry>> toDestroy;
    {
        std::lock_guard<std::mutex> lock(engineMutex_);
        toDestroy.swap(instances_);
        if (audioInitialized_) {
            deviceManager_.closeAudioDevice();
            audioInitialized_ = false;
        }
    }

    for (auto& kv : toDestroy) {
        if (!kv.second) continue;
        kv.second->editorWindow.reset();
        std::lock_guard<std::mutex> procLock(kv.second->processMutex);
        if (kv.second->processor) {
            kv.second->processor->releaseResources();
            kv.second->processor.reset();
        }
    }
}

std::shared_ptr<HostedPluginEntry> AudioHostEngine::findEntry(int instanceId) const {
    std::lock_guard<std::mutex> lock(engineMutex_);
    auto it = instances_.find(instanceId);
    return it != instances_.end() ? it->second : nullptr;
}

nlohmann::json AudioHostEngine::getStatus() const {
    nlohmann::json formats = nlohmann::json::array();
    for (int i = 0; i < formatManager_.getNumFormats(); ++i) {
        if (auto* fmt = formatManager_.getFormat(i)) {
            formats.push_back(fmt->getName().toLowerCase().toStdString());
        }
    }

    std::string deviceName;
    std::string deviceType;
    if (auto* dev = deviceManager_.getCurrentAudioDevice()) {
        deviceName = dev->getName().toStdString();
        deviceType = dev->getTypeName().toStdString();
    }

    size_t loadedCount = 0;
    {
        std::lock_guard<std::mutex> lock(engineMutex_);
        loadedCount = instances_.size();
    }

    return {
        { "ok", true },
        { "available", true },
        { "running", true },
        { "backend", "juce" },
        { "juceVersion", "8.0.4" },
        { "platform",
#if JUCE_WINDOWS
          "win32"
#elif JUCE_MAC
          "darwin"
#else
          "linux"
#endif
        },
        { "capabilities", formats },
        { "audioInitialized", audioInitialized_ },
        { "audioDevice", deviceName },
        { "audioDeviceType", deviceType },
        { "sampleRate", sampleRate_ },
        { "blockSize", blockSize_ },
        { "loadedCount", static_cast<int>(loadedCount) }
    };
}

std::vector<juce::File> AudioHostEngine::collectPluginFiles(const std::vector<std::string>& extraDirs) const {
    std::vector<juce::File> roots;
#if JUCE_WINDOWS
    roots.emplace_back("C:\\Program Files\\Common Files\\VST3");
    roots.emplace_back("C:\\Program Files (x86)\\Common Files\\VST3");
    roots.emplace_back("C:\\Program Files\\Steinberg\\VstPlugins");
    roots.emplace_back("C:\\Program Files\\VSTPlugins");
    roots.emplace_back("C:\\Program Files (x86)\\Steinberg\\VstPlugins");
    roots.emplace_back("C:\\Program Files (x86)\\VSTPlugins");
#elif JUCE_MAC
    roots.emplace_back("/Library/Audio/Plug-Ins/VST3");
    roots.emplace_back(juce::File::getSpecialLocation(juce::File::userHomeDirectory)
                           .getChildFile("Library/Audio/Plug-Ins/VST3"));
    roots.emplace_back("/Library/Audio/Plug-Ins/Components");
    roots.emplace_back(juce::File::getSpecialLocation(juce::File::userHomeDirectory)
                           .getChildFile("Library/Audio/Plug-Ins/Components"));
    roots.emplace_back("/Library/Audio/Plug-Ins/VST");
#else
    roots.emplace_back("/usr/lib/vst3");
    roots.emplace_back("/usr/local/lib/vst3");
    roots.emplace_back(juce::File::getSpecialLocation(juce::File::userHomeDirectory).getChildFile(".vst3"));
    roots.emplace_back("/usr/lib/vst");
#endif
    for (const auto& dir : extraDirs) {
        roots.emplace_back(juce::String::fromUTF8(dir.c_str()));
    }

    std::vector<juce::File> found;
    for (const auto& root : roots) {
        if (!root.exists() || !root.isDirectory()) continue;
        juce::Array<juce::File> items;
        root.findChildFiles(items, juce::File::findFilesAndDirectories, true, "*");
        for (const auto& f : items) {
            const auto lower = f.getFileName().toLowerCase();
            if (lower.endsWith(".vst3") || lower.endsWith(".component") || lower.endsWith(".vst") || lower.endsWith(".dll")) {
                found.push_back(f);
            }
        }
    }
    return found;
}

nlohmann::json AudioHostEngine::scanPlugins(const std::vector<std::string>& customFolders) {
    nlohmann::json results = nlohmann::json::array();
    const auto candidates = collectPluginFiles(customFolders);
    std::set<std::string> seen;

    for (const auto& file : candidates) {
        const std::string pathStr = file.getFullPathName().toStdString();
        if (!seen.insert(pathStr).second) continue;

        for (int i = 0; i < formatManager_.getNumFormats(); ++i) {
            auto* fmt = formatManager_.getFormat(i);
            if (!fmt || !fmt->fileMightContainThisPluginType(file.getFullPathName())) continue;

            juce::OwnedArray<juce::PluginDescription> descs;
            fmt->findAllTypesForFile(descs, file.getFullPathName());
            for (const auto* d : descs) {
                if (!d) continue;
                results.push_back({
                    { "name", d->name.toStdString() },
                    { "vendor", d->manufacturerName.toStdString() },
                    { "format", d->pluginFormatName.toStdString() },
                    { "filePath", d->fileOrIdentifier.toStdString() },
                    { "isInstrument", d->isInstrument },
                    { "category", d->category.toStdString() },
                    { "version", d->version.toStdString() },
                    { "uniqueId", d->uniqueId }
                });
            }
        }
    }

    return {
        { "ok", true },
        { "count", static_cast<int>(results.size()) },
        { "plugins", results }
    };
}

nlohmann::json AudioHostEngine::serializePluginParams(juce::AudioProcessor* processor) const {
    nlohmann::json arr = nlohmann::json::array();
    if (!processor) return arr;

    const auto& params = processor->getParameters();
    const int limit = std::min<int>(params.size(), 128);
    for (int i = 0; i < limit; ++i) {
        auto* p = params.getUnchecked(i);
        if (!p) continue;
        arr.push_back({
            { "id", i },
            { "name", p->getName(64).toStdString() },
            { "label", p->getLabel().toStdString() },
            { "value", static_cast<double>(p->getValue()) },
            { "defaultValue", static_cast<double>(p->getDefaultValue()) },
            { "stepCount", p->getNumSteps() }
        });
    }
    return arr;
}

nlohmann::json AudioHostEngine::loadPlugin(const std::string& filePath,
                                           const std::string& formatHint,
                                           double sampleRate,
                                           int blockSize) {
    if (filePath.empty()) {
        return { { "ok", false }, { "error", "Plugin path is empty." } };
    }

    const double sr = sampleRate > 1000.0 ? sampleRate : sampleRate_;
    const int bs = std::max(1024, blockSize > 0 ? std::clamp(blockSize, 64, 4096) : blockSize_);
    const juce::String pathJuce = juce::String::fromUTF8(filePath.c_str());
    const juce::String hintLower = juce::String::fromUTF8(formatHint.c_str()).toLowerCase();

    juce::OwnedArray<juce::PluginDescription> matched;
    for (int i = 0; i < formatManager_.getNumFormats(); ++i) {
        auto* fmt = formatManager_.getFormat(i);
        if (!fmt) continue;

        const auto fmtNameLower = fmt->getName().toLowerCase();
        if (hintLower.isNotEmpty() && hintLower != "auto") {
            if (hintLower == "vst3" && !fmtNameLower.contains("vst3")) continue;
            if (hintLower == "vst2" && fmtNameLower.contains("vst3")) continue;
            if (hintLower == "au" && !fmtNameLower.contains("audiounit")) continue;
        }

        if (!fmt->fileMightContainThisPluginType(pathJuce)) continue;
        fmt->findAllTypesForFile(matched, pathJuce);
        if (!matched.isEmpty()) break;
    }

    if (matched.isEmpty()) {
        return {
            { "ok", false },
            { "error",
              "Could not open \"" + filePath +
                  "\" — make sure this plugin is a valid 64-bit VST3 or VST2 plugin." }
        };
    }

    const auto* desc = matched.getFirst();
    juce::String loadErr;
    auto plugin = formatManager_.createPluginInstance(*desc, sr, bs, loadErr);
    if (!plugin) {
        return {
            { "ok", false },
            { "error", loadErr.isNotEmpty() ? loadErr.toStdString() : "Failed to instantiate plugin." }
        };
    }

    if (plugin->getTotalNumOutputChannels() == 0) {
        plugin->enableAllBuses();
    }

    auto entry = std::make_shared<HostedPluginEntry>();
    entry->playHead.update(0.0, sr, 120.0, false);
    plugin->setPlayHead(&entry->playHead);
    plugin->setNonRealtime(false);
    plugin->suspendProcessing(false);
    plugin->setRateAndBufferSizeDetails(sr, bs);
    plugin->prepareToPlay(sr, bs);

    // Pump one silent warmup block on load so plugins that monitor host processBlock activity wake cleanly
    {
        const int warmCh = std::max(2, std::max(plugin->getTotalNumInputChannels(), plugin->getTotalNumOutputChannels()));
        juce::AudioBuffer<float> warmBuf(warmCh, bs);
        warmBuf.clear();
        juce::MidiBuffer emptyMidi;
        plugin->processBlock(warmBuf, emptyMidi);
    }

    const bool isInstrument = desc->isInstrument || plugin->acceptsMidi();
    const bool hasEditor = plugin->hasEditor();
    const int numInputs = plugin->getTotalNumInputChannels();
    const int numOutputs = plugin->getTotalNumOutputChannels();
    const std::string name = desc->name.toStdString();
    const std::string vendor = desc->manufacturerName.toStdString();
    const std::string fmtName = desc->pluginFormatName.toStdString();

    const auto paramsJson = serializePluginParams(plugin.get());

    entry->filePath = filePath;
    entry->format = fmtName;
    entry->name = name;
    entry->vendor = vendor;
    entry->isInstrument = isInstrument;
    entry->hasEditor = hasEditor;
    entry->preparedSampleRate = sr;
    entry->preparedBlockSize = bs;
    entry->processor = std::move(plugin);

    int assignedId = 0;
    {
        std::lock_guard<std::mutex> lock(engineMutex_);
        assignedId = nextInstanceId_++;
        entry->instanceId = assignedId;
        instances_[assignedId] = entry;
    }

    return {
        { "ok", true },
        { "instanceId", assignedId },
        { "format", fmtName },
        { "name", name },
        { "vendor", vendor },
        { "isInstrument", isInstrument },
        { "hasEditor", hasEditor },
        { "numInputs", numInputs },
        { "numOutputs", numOutputs },
        { "params", paramsJson }
    };
}

nlohmann::json AudioHostEngine::unloadPlugin(int instanceId) {
    std::shared_ptr<HostedPluginEntry> entry;
    {
        std::lock_guard<std::mutex> lock(engineMutex_);
        auto it = instances_.find(instanceId);
        if (it == instances_.end()) {
            return { { "ok", false }, { "error", "Plugin instance not found." } };
        }
        entry = it->second;
        instances_.erase(it);
    }

    if (entry) {
        entry->editorWindow.reset();
        std::lock_guard<std::mutex> procLock(entry->processMutex);
        if (entry->processor) {
            entry->processor->releaseResources();
            entry->processor.reset();
        }
    }
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::getParams(int instanceId) {
    auto entry = findEntry(instanceId);
    if (!entry) {
        return { { "ok", false }, { "params", nlohmann::json::array() } };
    }
    std::lock_guard<std::mutex> procLock(entry->processMutex);
    if (!entry->processor) {
        return { { "ok", false }, { "params", nlohmann::json::array() } };
    }
    return {
        { "ok", true },
        { "params", serializePluginParams(entry->processor.get()) }
    };
}

nlohmann::json AudioHostEngine::setParam(int instanceId, int paramId, double normalizedValue) {
    auto entry = findEntry(instanceId);
    if (!entry) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    std::lock_guard<std::mutex> procLock(entry->processMutex);
    auto* proc = entry->processor.get();
    if (!proc) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    const auto& params = proc->getParameters();
    if (paramId < 0 || paramId >= params.size()) {
        return { { "ok", false }, { "error", "Parameter ID out of range." } };
    }
    const float clamped = static_cast<float>(std::clamp(normalizedValue, 0.0, 1.0));
    params.getUnchecked(paramId)->setValueNotifyingHost(clamped);
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::sendMidi(int instanceId, const nlohmann::json& eventsJson) {
    auto entry = findEntry(instanceId);
    if (!entry || !entry->processor) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    if (eventsJson.is_array()) {
        std::lock_guard<std::mutex> midiLock(entry->midiMutex);
        for (const auto& ev : eventsJson) {
            const int delta = std::max(0, ev.value("deltaFrames", 0));
            const uint8_t status = static_cast<uint8_t>(std::clamp(ev.value("status", 0), 0, 255));
            const uint8_t data1 = static_cast<uint8_t>(std::clamp(ev.value("data1", 0), 0, 127));
            const uint8_t data2 = static_cast<uint8_t>(std::clamp(ev.value("data2", 0), 0, 127));
            entry->pendingMidi.addEvent(juce::MidiMessage(status, data1, data2), delta);
        }
    }
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::processBlock(int instanceId,
                                             int numFrames,
                                             const std::vector<float>& inL,
                                             const std::vector<float>& inR,
                                             const nlohmann::json& midiJson,
                                             double samplePos,
                                             double bpm,
                                             bool isPlaying,
                                             bool binaryAudio) {
    auto entry = findEntry(instanceId);
    if (!entry) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }

    std::lock_guard<std::mutex> procLock(entry->processMutex);
    auto* proc = entry->processor.get();
    if (!proc) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }

    const int n = std::clamp(numFrames, 1, 8192);
    if (n > entry->preparedBlockSize) {
        proc->prepareToPlay(entry->preparedSampleRate, n);
        entry->preparedBlockSize = n;
    }

    entry->playHead.update(samplePos, entry->preparedSampleRate, bpm, isPlaying);

    const int numCh = std::max(2, std::max(proc->getTotalNumInputChannels(), proc->getTotalNumOutputChannels()));
    juce::AudioBuffer<float> buf(numCh, n);
    buf.clear();

    for (int i = 0; i < n && i < static_cast<int>(inL.size()); ++i) {
        const float s = inL[static_cast<size_t>(i)];
        buf.setSample(0, i, std::isfinite(s) ? s : 0.0f);
    }
    if (numCh > 1) {
        for (int i = 0; i < n && i < static_cast<int>(inR.size()); ++i) {
            const float s = inR[static_cast<size_t>(i)];
            buf.setSample(1, i, std::isfinite(s) ? s : 0.0f);
        }
    }

    juce::MidiBuffer midi;
    {
        std::lock_guard<std::mutex> midiLock(entry->midiMutex);
        midi.swapWith(entry->pendingMidi);
    }
    if (midiJson.is_array()) {
        for (const auto& ev : midiJson) {
            const int delta = std::clamp(ev.value("deltaFrames", 0), 0, n - 1);
            const uint8_t status = static_cast<uint8_t>(std::clamp(ev.value("status", 0), 0, 255));
            const uint8_t data1 = static_cast<uint8_t>(std::clamp(ev.value("data1", 0), 0, 127));
            const uint8_t data2 = static_cast<uint8_t>(std::clamp(ev.value("data2", 0), 0, 127));
            midi.addEvent(juce::MidiMessage(status, data1, data2), delta);
        }
    }

    proc->processBlock(buf, midi);

    auto sanitize = [](float s) -> float {
        if (!std::isfinite(s)) return 0.0f;
        return std::clamp(s, -4.0f, 4.0f);
    };

    std::vector<float> outL(static_cast<size_t>(n));
    std::vector<float> outR(static_cast<size_t>(n));
    for (int i = 0; i < n; ++i) {
        const float l = sanitize(buf.getSample(0, i));
        const float r = numCh > 1 ? sanitize(buf.getSample(1, i)) : l;
        outL[static_cast<size_t>(i)] = l;
        outR[static_cast<size_t>(i)] = r;
    }

    if (binaryAudio) {
        const size_t byteLen = outL.size() * sizeof(float);
        return {
            { "ok", true },
            { "frames", n },
            { "leftB64", juce::Base64::toBase64(outL.data(), byteLen).toStdString() },
            { "rightB64", juce::Base64::toBase64(outR.data(), byteLen).toStdString() }
        };
    }

    return {
        { "ok", true },
        { "frames", n },
        { "left", outL },
        { "right", outR }
    };
}

nlohmann::json AudioHostEngine::openEditor(int instanceId) {
    auto entry = findEntry(instanceId);
    if (!entry || !entry->processor) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }

    if (entry->editorWindow) {
        entry->editorWindow->setVisible(true);
        entry->editorWindow->setAlwaysOnTop(true);
        entry->editorWindow->toFront(true);
        juce::Component::SafePointer<PluginEditorWindow> safeWin(entry->editorWindow.get());
        juce::Timer::callAfterDelay(150, [safeWin]() {
            if (safeWin != nullptr) {
                safeWin->setAlwaysOnTop(false);
                safeWin->toFront(true);
            }
        });
        return {
            { "ok", true },
            { "width", entry->editorWindow->getWidth() },
            { "height", entry->editorWindow->getHeight() }
        };
    }

    juce::AudioProcessorEditor* editor = nullptr;
    {
        std::lock_guard<std::mutex> procLock(entry->processMutex);
        auto* proc = entry->processor.get();
        if (!proc || !proc->hasEditor()) {
            return { { "ok", false }, { "error", "This plugin does not expose a native editor GUI." } };
        }
        editor = proc->createEditorIfNeeded();
    }
    if (!editor) {
        return { { "ok", false }, { "error", "Plugin failed to create its editor window." } };
    }

    const juce::String title = juce::String::fromUTF8(entry->name.c_str()) + " (" +
                               juce::String::fromUTF8(entry->format.c_str()) + ")";
    const int closedId = entry->instanceId;
    entry->editorWindow = std::make_unique<PluginEditorWindow>(
        title,
        editor,
        [this, closedId]() {
            juce::MessageManager::callAsync([this, closedId]() {
                if (auto found = findEntry(closedId)) {
                    found->editorWindow.reset();
                }
            });
        });

    return {
        { "ok", true },
        { "width", entry->editorWindow->getWidth() },
        { "height", entry->editorWindow->getHeight() }
    };
}

nlohmann::json AudioHostEngine::closeEditor(int instanceId) {
    auto entry = findEntry(instanceId);
    if (!entry) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    entry->editorWindow.reset();
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::getState(int instanceId) {
    auto entry = findEntry(instanceId);
    if (!entry) {
        return { { "ok", false }, { "stateBase64", "" } };
    }
    std::lock_guard<std::mutex> procLock(entry->processMutex);
    if (!entry->processor) {
        return { { "ok", false }, { "stateBase64", "" } };
    }
    juce::MemoryBlock block;
    entry->processor->getStateInformation(block);
    const juce::String b64 = juce::Base64::toBase64(block.getData(), block.getSize());
    return {
        { "ok", true },
        { "stateBase64", b64.toStdString() }
    };
}

nlohmann::json AudioHostEngine::setState(int instanceId, const std::string& stateBase64) {
    auto entry = findEntry(instanceId);
    if (!entry) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    std::lock_guard<std::mutex> procLock(entry->processMutex);
    if (!entry->processor) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    juce::MemoryOutputStream mos;
    if (!juce::Base64::convertFromBase64(mos, juce::String::fromUTF8(stateBase64.c_str()))) {
        return { { "ok", false }, { "error", "Invalid base64 plugin state." } };
    }
    entry->processor->setStateInformation(mos.getData(), static_cast<int>(mos.getDataSize()));
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::listAudioDevices() {
    nlohmann::json types = nlohmann::json::array();
    auto rawTypes = deviceManager_.getAvailableDeviceTypes();
    std::vector<juce::AudioIODeviceType*> sortedTypes(rawTypes.begin(), rawTypes.end());
    std::sort(sortedTypes.begin(), sortedTypes.end(), [](juce::AudioIODeviceType* a, juce::AudioIODeviceType* b) {
        auto rank = [](juce::AudioIODeviceType* t) -> int {
            if (!t) return 99;
            const auto name = t->getTypeName();
            if (name.equalsIgnoreCase("ASIO")) return 0;
            if (name.containsIgnoreCase("Exclusive")) return 1;
            if (name.equalsIgnoreCase("CoreAudio")) return 2;
            if (name.equalsIgnoreCase("Windows Audio")) return 3;
            if (name.equalsIgnoreCase("DirectSound")) return 4;
            return 5;
        };
        return rank(a) < rank(b);
    });
    for (auto* type : sortedTypes) {
        if (!type) continue;
        type->scanForDevices();
        nlohmann::json inputs = nlohmann::json::array();
        nlohmann::json outputs = nlohmann::json::array();
        for (const auto& name : type->getDeviceNames(true)) inputs.push_back(name.toStdString());
        for (const auto& name : type->getDeviceNames(false)) outputs.push_back(name.toStdString());
        types.push_back({
            { "type", type->getTypeName().toStdString() },
            { "inputs", inputs },
            { "outputs", outputs }
        });
    }

    auto setup = deviceManager_.getAudioDeviceSetup();
    auto* activeDev = deviceManager_.getCurrentAudioDevice();
    const juce::String currentTypeName = deviceManager_.getCurrentAudioDeviceType();
    const bool isExclusive =
        currentTypeName.equalsIgnoreCase("ASIO") ||
        currentTypeName.containsIgnoreCase("Exclusive") ||
        currentTypeName.equalsIgnoreCase("CoreAudio");
    const bool isSharedMode =
        currentTypeName.equalsIgnoreCase("Windows Audio") ||
        currentTypeName.equalsIgnoreCase("DirectSound");

    nlohmann::json sampleRates = nlohmann::json::array();
    nlohmann::json bufferSizes = nlohmann::json::array();
    bool hasControlPanel = false;
    int inputLatencySamples = 0;
    int outputLatencySamples = 0;
    double activeSampleRate = setup.sampleRate > 0.0 ? setup.sampleRate : sampleRate_;
    int activeBufferSize = setup.bufferSize > 0 ? setup.bufferSize : blockSize_;

    if (activeDev != nullptr) {
        activeSampleRate = activeDev->getCurrentSampleRate();
        activeBufferSize = activeDev->getCurrentBufferSizeSamples();
        hasControlPanel = activeDev->hasControlPanel();
        inputLatencySamples = activeDev->getInputLatencyInSamples();
        outputLatencySamples = activeDev->getOutputLatencyInSamples();
        for (const double sr : activeDev->getAvailableSampleRates()) {
            sampleRates.push_back(sr);
        }
        for (const int bs : activeDev->getAvailableBufferSizes()) {
            bufferSizes.push_back(bs);
        }
    }

    const double roundTripLatencyMs = activeSampleRate > 0.0
        ? (static_cast<double>(inputLatencySamples + outputLatencySamples) / activeSampleRate) * 1000.0
        : 0.0;

    nlohmann::json installedAsio = nlohmann::json::array();
    for (const auto& d : enumerateInstalledAsioDrivers()) {
        installedAsio.push_back(d);
    }

#if defined(JUCE_ASIO) && JUCE_ASIO
    const bool asioCompiled = true;
#else
    const bool asioCompiled = false;
#endif

    nlohmann::json midiInputs = nlohmann::json::array();
    for (const auto& dev : juce::MidiInput::getAvailableDevices()) {
        midiInputs.push_back({
            { "name", dev.name.toStdString() },
            { "id", dev.identifier.toStdString() }
        });
    }

    return {
        { "ok", true },
        { "currentType", currentTypeName.toStdString() },
        { "currentInput", setup.inputDeviceName.toStdString() },
        { "currentOutput", setup.outputDeviceName.toStdString() },
        { "isExclusive", isExclusive },
        { "isSharedMode", isSharedMode },
        { "sampleRate", activeSampleRate },
        { "bufferSize", activeBufferSize },
        { "actualSampleRate", activeSampleRate },
        { "actualBufferSize", activeBufferSize },
        { "requestedSampleRate", sampleRate_ },
        { "requestedBufferSize", blockSize_ },
        { "sampleRates", sampleRates },
        { "bufferSizes", bufferSizes },
        { "hasControlPanel", hasControlPanel },
        { "inputLatencySamples", inputLatencySamples },
        { "outputLatencySamples", outputLatencySamples },
        { "roundTripLatencyMs", roundTripLatencyMs },
        { "asioCompiled", asioCompiled },
        { "installedAsioDrivers", installedAsio },
        { "deviceTypes", types },
        { "midiInputs", midiInputs }
    };
}

nlohmann::json AudioHostEngine::listMidiDevices() {
    nlohmann::json inputs = nlohmann::json::array();
    nlohmann::json outputs = nlohmann::json::array();
    for (const auto& dev : juce::MidiInput::getAvailableDevices()) {
        inputs.push_back({
            { "name", dev.name.toStdString() },
            { "id", dev.identifier.toStdString() },
            { "direction", "input" }
        });
    }
    for (const auto& dev : juce::MidiOutput::getAvailableDevices()) {
        outputs.push_back({
            { "name", dev.name.toStdString() },
            { "id", dev.identifier.toStdString() },
            { "direction", "output" }
        });
    }
    return {
        { "ok", true },
        { "inputs", inputs },
        { "outputs", outputs }
    };
}

nlohmann::json AudioHostEngine::setAudioDevice(const nlohmann::json& opts) {
    juce::String requestedType;
    if (opts.contains("deviceType") && opts["deviceType"].is_string()) {
        requestedType = juce::String::fromUTF8(opts["deviceType"].get<std::string>().c_str());
        if (requestedType.isNotEmpty() && requestedType != "auto") {
            deviceManager_.setCurrentAudioDeviceType(requestedType, true);
        }
    }

    const juce::String activeType = deviceManager_.getCurrentAudioDeviceType();
    const bool isAsio = activeType.equalsIgnoreCase("ASIO");
    const bool isExclusiveWasapi = activeType.containsIgnoreCase("Exclusive");

    auto setup = deviceManager_.getAudioDeviceSetup();
    const double reqSr = opts.contains("sampleRate") && opts["sampleRate"].is_number()
        ? opts["sampleRate"].get<double>()
        : sampleRate_;
    const int reqBs = opts.contains("bufferSize") && opts["bufferSize"].is_number_integer()
        ? opts["bufferSize"].get<int>()
        : blockSize_;

    if (opts.contains("inputDevice") && opts["inputDevice"].is_string()) {
        setup.inputDeviceName = juce::String::fromUTF8(opts["inputDevice"].get<std::string>().c_str());
    }
    if (opts.contains("outputDevice") && opts["outputDevice"].is_string()) {
        setup.outputDeviceName = juce::String::fromUTF8(opts["outputDevice"].get<std::string>().c_str());
    }
    // Resolve default device name when switching to WASAPI Exclusive so JUCE binds an active endpoint
    if (isExclusiveWasapi && setup.outputDeviceName.isEmpty()) {
        if (auto* t = deviceManager_.getCurrentDeviceTypeObject()) {
            t->scanForDevices();
            const auto outNames = t->getDeviceNames(false);
            const int defIdx = t->getDefaultDeviceIndex(false);
            if (!outNames.isEmpty()) {
                setup.outputDeviceName = (defIdx >= 0 && defIdx < outNames.size()) ? outNames[defIdx] : outNames[0];
            }
        }
    }
    // ASIO drivers require matching input and output device names when both are specified.
    if (isAsio) {
        if (setup.outputDeviceName.isNotEmpty() && setup.inputDeviceName != setup.outputDeviceName) {
            setup.inputDeviceName = setup.outputDeviceName;
        } else if (setup.inputDeviceName.isNotEmpty() && setup.outputDeviceName.isEmpty()) {
            setup.outputDeviceName = setup.inputDeviceName;
        }
    }
    if (opts.contains("sampleRate") && opts["sampleRate"].is_number()) {
        const double sr = opts["sampleRate"].get<double>();
        if (sr >= 8000.0 && sr <= 384000.0) {
            setup.sampleRate = sr;
        }
    }
    if (opts.contains("bufferSize") && opts["bufferSize"].is_number_integer()) {
        const int bs = opts["bufferSize"].get<int>();
        if (bs >= 16 && bs <= 8192) {
            setup.bufferSize = bs;
        }
    }
    if (opts.contains("inputChannels") && opts["inputChannels"].is_number_integer()) {
        const int inCount = std::clamp(opts["inputChannels"].get<int>(), 0, 64);
        setup.useDefaultInputChannels = false;
        setup.inputChannels.clear();
        if (inCount > 0) {
            setup.inputChannels.setRange(0, inCount, true);
        }
    }
    if (opts.contains("outputChannels") && opts["outputChannels"].is_number_integer()) {
        const int outCount = std::clamp(opts["outputChannels"].get<int>(), 1, 64);
        setup.useDefaultOutputChannels = false;
        setup.outputChannels.clear();
        setup.outputChannels.setRange(0, outCount, true);
    }

    const juce::String err = deviceManager_.setAudioDeviceSetup(setup, true);
    if (err.isNotEmpty()) {
        return { { "ok", false }, { "error", err.toStdString() } };
    }

    double newSr = sampleRate_;
    int newBs = blockSize_;
    int inLat = 0;
    int outLat = 0;
    if (auto* dev = deviceManager_.getCurrentAudioDevice()) {
        newSr = dev->getCurrentSampleRate();
        newBs = dev->getCurrentBufferSizeSamples();
        inLat = dev->getInputLatencyInSamples();
        outLat = dev->getOutputLatencyInSamples();
    }

    std::fprintf(stderr,
        "[HexaNativeHost] Device applied type=%s in=\"%s\" out=\"%s\" reqSR=%.0f actSR=%.0f reqBS=%d actBS=%d inLat=%d outLat=%d\n",
        activeType.toRawUTF8(),
        setup.inputDeviceName.toRawUTF8(),
        setup.outputDeviceName.toRawUTF8(),
        reqSr, newSr, reqBs, newBs, inLat, outLat);
    std::fflush(stderr);

    const bool changed = std::abs(newSr - sampleRate_) > 0.5 || newBs != blockSize_;
    sampleRate_ = newSr;
    blockSize_ = newBs;

    if (changed) {
        std::vector<std::shared_ptr<HostedPluginEntry>> entries;
        {
            std::lock_guard<std::mutex> lock(engineMutex_);
            entries.reserve(instances_.size());
            for (const auto& kv : instances_) {
                if (kv.second) entries.push_back(kv.second);
            }
        }
        for (const auto& entry : entries) {
            std::lock_guard<std::mutex> procLock(entry->processMutex);
            if (entry->processor) {
                entry->processor->releaseResources();
                entry->processor->prepareToPlay(sampleRate_, blockSize_);
                entry->preparedSampleRate = sampleRate_;
                entry->preparedBlockSize = blockSize_;
            }
        }
    }

    auto result = listAudioDevices();
    result["requestedSampleRate"] = reqSr;
    result["requestedBufferSize"] = reqBs;
    return result;
}

nlohmann::json AudioHostEngine::openAudioControlPanel() {
    auto* dev = deviceManager_.getCurrentAudioDevice();
    if (dev == nullptr) {
        return { { "ok", false }, { "error", "No active audio device." } };
    }
    if (!dev->hasControlPanel()) {
        return { { "ok", false }, { "error", "Active audio driver does not provide a control panel." } };
    }
    const bool opened = dev->showControlPanel();
    if (!opened) {
        return { { "ok", false }, { "error", "Audio driver failed to open its control panel." } };
    }
    return { { "ok", true } };
}

bool AudioHostEngine::runSelfTest(std::string& summaryOut) {
    const int numFormats = formatManager_.getNumFormats();
    std::string fmtList;
    for (int i = 0; i < numFormats; ++i) {
        if (i > 0) fmtList += ",";
        fmtList += formatManager_.getFormat(i)->getName().toStdString();
    }
    summaryOut = "HEXA_NATIVE_HOST_SELF_TEST_OK formats=" + fmtList;
    return numFormats > 0;
}

} // namespace hexa
