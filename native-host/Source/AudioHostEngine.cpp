#include "AudioHostEngine.h"

#include <algorithm>
#include <cmath>
#include <set>

namespace hexa {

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

    audioInNode_ = graph_.addNode(
        std::make_unique<juce::AudioProcessorGraph::AudioGraphIOProcessor>(
            juce::AudioProcessorGraph::AudioGraphIOProcessor::audioInputNode));
    audioOutNode_ = graph_.addNode(
        std::make_unique<juce::AudioProcessorGraph::AudioGraphIOProcessor>(
            juce::AudioProcessorGraph::AudioGraphIOProcessor::audioOutputNode));
    midiInNode_ = graph_.addNode(
        std::make_unique<juce::AudioProcessorGraph::AudioGraphIOProcessor>(
            juce::AudioProcessorGraph::AudioGraphIOProcessor::midiInputNode));
}

AudioHostEngine::~AudioHostEngine() {
    shutdown();
}

bool AudioHostEngine::initializeAudio(std::string& errorOut) {
    std::lock_guard<std::mutex> lock(engineMutex_);
    if (audioInitialized_) return true;

    const juce::String err = deviceManager_.initialiseWithDefaultDevices(2, 2);
    if (err.isNotEmpty()) {
        // Still allow headless plugin loading/processing (e.g. CI or systems without audio device)
        errorOut = err.toStdString();
        graph_.setPlayConfigDetails(2, 2, sampleRate_, blockSize_);
        graph_.prepareToPlay(sampleRate_, blockSize_);
        return false;
    }

    if (auto* device = deviceManager_.getCurrentAudioDevice()) {
        sampleRate_ = device->getCurrentSampleRate() > 1000.0 ? device->getCurrentSampleRate() : 48000.0;
        blockSize_ = device->getCurrentBufferSizeSamples() > 0 ? device->getCurrentBufferSizeSamples() : 512;
    }

    graph_.setPlayConfigDetails(2, 2, sampleRate_, blockSize_);
    graph_.prepareToPlay(sampleRate_, blockSize_);
    graphPlayer_.setProcessor(&graph_);
    deviceManager_.addAudioCallback(&graphPlayer_);
    audioInitialized_ = true;
    return true;
}

void AudioHostEngine::shutdown() {
    // Close any open native plugin editors first on the message thread
    for (auto& kv : instances_) {
        kv.second->editorWindow.reset();
    }

    if (audioInitialized_) {
        deviceManager_.removeAudioCallback(&graphPlayer_);
        graphPlayer_.setProcessor(nullptr);
        deviceManager_.closeAudioDevice();
        audioInitialized_ = false;
    }

    instances_.clear();
    graph_.clear();
}

void AudioHostEngine::rebuildGraphConnections() {
    for (const auto& conn : graph_.getConnections()) {
        graph_.removeConnection(conn);
    }

    if (!audioOutNode_) return;

    for (const auto& kv : instances_) {
        const auto& entry = kv.second;
        if (!entry || !entry->graphNode) continue;

        auto* proc = entry->graphNode->getProcessor();
        if (!proc) continue;

        const int outCh = std::min(2, proc->getTotalNumOutputChannels());
        for (int ch = 0; ch < outCh; ++ch) {
            graph_.addConnection({
                { entry->graphNode->nodeID, ch },
                { audioOutNode_->nodeID, ch }
            });
        }

        if (entry->isInstrument && midiInNode_) {
            graph_.addConnection({
                { midiInNode_->nodeID, juce::AudioProcessorGraph::midiChannelIndex },
                { entry->graphNode->nodeID, juce::AudioProcessorGraph::midiChannelIndex }
            });
        } else if (audioInNode_) {
            const int inCh = std::min(2, proc->getTotalNumInputChannels());
            for (int ch = 0; ch < inCh; ++ch) {
                graph_.addConnection({
                    { audioInNode_->nodeID, ch },
                    { entry->graphNode->nodeID, ch }
                });
            }
        }
    }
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
        { "loadedCount", static_cast<int>(instances_.size()) }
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
    const int bs = blockSize > 0 ? std::clamp(blockSize, 64, 4096) : blockSize_;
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

    const bool isInstrument = desc->isInstrument || plugin->acceptsMidi();
    const bool hasEditor = plugin->hasEditor();
    const int numInputs = plugin->getTotalNumInputChannels();
    const int numOutputs = plugin->getTotalNumOutputChannels();
    const std::string name = desc->name.toStdString();
    const std::string vendor = desc->manufacturerName.toStdString();
    const std::string fmtName = desc->pluginFormatName.toStdString();

    plugin->setRateAndBufferSizeDetails(sr, bs);
    plugin->prepareToPlay(sr, bs);

    const auto paramsJson = serializePluginParams(plugin.get());

    auto entry = std::make_unique<HostedPluginEntry>();
    entry->instanceId = nextInstanceId_++;
    entry->filePath = filePath;
    entry->format = fmtName;
    entry->name = name;
    entry->vendor = vendor;
    entry->isInstrument = isInstrument;
    entry->hasEditor = hasEditor;

    const int assignedId = entry->instanceId;
    entry->graphNode = graph_.addNode(std::move(plugin));

    {
        std::lock_guard<std::mutex> lock(engineMutex_);
        instances_[assignedId] = std::move(entry);
        rebuildGraphConnections();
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
    std::lock_guard<std::mutex> lock(engineMutex_);
    auto it = instances_.find(instanceId);
    if (it == instances_.end()) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    it->second->editorWindow.reset();
    if (it->second->graphNode) {
        graph_.removeNode(it->second->graphNode->nodeID);
    }
    instances_.erase(it);
    rebuildGraphConnections();
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::getParams(int instanceId) {
    std::lock_guard<std::mutex> lock(engineMutex_);
    auto it = instances_.find(instanceId);
    if (it == instances_.end() || !it->second->graphNode) {
        return { { "ok", false }, { "params", nlohmann::json::array() } };
    }
    return {
        { "ok", true },
        { "params", serializePluginParams(it->second->graphNode->getProcessor()) }
    };
}

nlohmann::json AudioHostEngine::setParam(int instanceId, int paramId, double normalizedValue) {
    std::lock_guard<std::mutex> lock(engineMutex_);
    auto it = instances_.find(instanceId);
    if (it == instances_.end() || !it->second->graphNode) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    auto* proc = it->second->graphNode->getProcessor();
    const auto& params = proc->getParameters();
    if (paramId < 0 || paramId >= params.size()) {
        return { { "ok", false }, { "error", "Parameter ID out of range." } };
    }
    const float clamped = static_cast<float>(std::clamp(normalizedValue, 0.0, 1.0));
    params.getUnchecked(paramId)->setValueNotifyingHost(clamped);
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::sendMidi(int instanceId, const nlohmann::json& eventsJson) {
    auto it = instances_.find(instanceId);
    if (it == instances_.end() || !it->second->graphNode) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    if (eventsJson.is_array()) {
        std::lock_guard<std::mutex> midiLock(it->second->midiMutex);
        for (const auto& ev : eventsJson) {
            const int delta = std::max(0, ev.value("deltaFrames", 0));
            const uint8_t status = static_cast<uint8_t>(std::clamp(ev.value("status", 0), 0, 255));
            const uint8_t data1 = static_cast<uint8_t>(std::clamp(ev.value("data1", 0), 0, 127));
            const uint8_t data2 = static_cast<uint8_t>(std::clamp(ev.value("data2", 0), 0, 127));
            it->second->pendingMidi.addEvent(juce::MidiMessage(status, data1, data2), delta);
        }
    }
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::processBlock(int instanceId,
                                             int numFrames,
                                             const std::vector<float>& inL,
                                             const std::vector<float>& inR,
                                             const nlohmann::json& midiJson,
                                             double,
                                             double,
                                             bool) {
    auto it = instances_.find(instanceId);
    if (it == instances_.end() || !it->second->graphNode) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }

    auto* proc = it->second->graphNode->getProcessor();
    const int n = std::clamp(numFrames, 1, 8192);
    const int numCh = std::max(2, std::max(proc->getTotalNumInputChannels(), proc->getTotalNumOutputChannels()));
    juce::AudioBuffer<float> buf(numCh, n);
    buf.clear();

    for (int i = 0; i < n && i < static_cast<int>(inL.size()); ++i) {
        buf.setSample(0, i, inL[static_cast<size_t>(i)]);
    }
    if (numCh > 1) {
        for (int i = 0; i < n && i < static_cast<int>(inR.size()); ++i) {
            buf.setSample(1, i, inR[static_cast<size_t>(i)]);
        }
    }

    juce::MidiBuffer midi;
    {
        std::lock_guard<std::mutex> midiLock(it->second->midiMutex);
        midi.swapWith(it->second->pendingMidi);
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

    std::vector<float> outL(static_cast<size_t>(n));
    std::vector<float> outR(static_cast<size_t>(n));
    for (int i = 0; i < n; ++i) {
        outL[static_cast<size_t>(i)] = buf.getSample(0, i);
        outR[static_cast<size_t>(i)] = numCh > 1 ? buf.getSample(1, i) : outL[static_cast<size_t>(i)];
    }

    return {
        { "ok", true },
        { "frames", n },
        { "left", outL },
        { "right", outR }
    };
}

nlohmann::json AudioHostEngine::openEditor(int instanceId) {
    auto it = instances_.find(instanceId);
    if (it == instances_.end() || !it->second->graphNode) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }

    auto* entry = it->second.get();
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

    auto* proc = entry->graphNode->getProcessor();
    if (!proc || !proc->hasEditor()) {
        return { { "ok", false }, { "error", "This plugin does not expose a native editor GUI." } };
    }

    auto* editor = proc->createEditorIfNeeded();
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
                std::lock_guard<std::mutex> lock(engineMutex_);
                auto found = instances_.find(closedId);
                if (found != instances_.end() && found->second) {
                    found->second->editorWindow.reset();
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
    auto it = instances_.find(instanceId);
    if (it == instances_.end()) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    it->second->editorWindow.reset();
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::getState(int instanceId) {
    std::lock_guard<std::mutex> lock(engineMutex_);
    auto it = instances_.find(instanceId);
    if (it == instances_.end() || !it->second->graphNode) {
        return { { "ok", false }, { "stateBase64", "" } };
    }
    juce::MemoryBlock block;
    it->second->graphNode->getProcessor()->getStateInformation(block);
    const juce::String b64 = juce::Base64::toBase64(block.getData(), block.getSize());
    return {
        { "ok", true },
        { "stateBase64", b64.toStdString() }
    };
}

nlohmann::json AudioHostEngine::setState(int instanceId, const std::string& stateBase64) {
    std::lock_guard<std::mutex> lock(engineMutex_);
    auto it = instances_.find(instanceId);
    if (it == instances_.end() || !it->second->graphNode) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    juce::MemoryOutputStream mos;
    if (!juce::Base64::convertFromBase64(mos, juce::String::fromUTF8(stateBase64.c_str()))) {
        return { { "ok", false }, { "error", "Invalid base64 plugin state." } };
    }
    it->second->graphNode->getProcessor()->setStateInformation(mos.getData(), static_cast<int>(mos.getDataSize()));
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::listAudioDevices() {
    nlohmann::json types = nlohmann::json::array();
    for (auto* type : deviceManager_.getAvailableDeviceTypes()) {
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
    return {
        { "ok", true },
        { "currentType", deviceManager_.getCurrentAudioDeviceType().toStdString() },
        { "currentInput", setup.inputDeviceName.toStdString() },
        { "currentOutput", setup.outputDeviceName.toStdString() },
        { "sampleRate", setup.sampleRate },
        { "bufferSize", setup.bufferSize },
        { "deviceTypes", types }
    };
}

nlohmann::json AudioHostEngine::setAudioDevice(const nlohmann::json& opts) {
    if (opts.contains("deviceType") && opts["deviceType"].is_string()) {
        deviceManager_.setCurrentAudioDeviceType(
            juce::String::fromUTF8(opts["deviceType"].get<std::string>().c_str()), true);
    }

    auto setup = deviceManager_.getAudioDeviceSetup();
    if (opts.contains("inputDevice") && opts["inputDevice"].is_string()) {
        setup.inputDeviceName = juce::String::fromUTF8(opts["inputDevice"].get<std::string>().c_str());
    }
    if (opts.contains("outputDevice") && opts["outputDevice"].is_string()) {
        setup.outputDeviceName = juce::String::fromUTF8(opts["outputDevice"].get<std::string>().c_str());
    }
    if (opts.contains("sampleRate") && opts["sampleRate"].is_number()) {
        setup.sampleRate = opts["sampleRate"].get<double>();
    }
    if (opts.contains("bufferSize") && opts["bufferSize"].is_number_integer()) {
        setup.bufferSize = opts["bufferSize"].get<int>();
    }

    const juce::String err = deviceManager_.setAudioDeviceSetup(setup, true);
    if (err.isNotEmpty()) {
        return { { "ok", false }, { "error", err.toStdString() } };
    }

    if (auto* dev = deviceManager_.getCurrentAudioDevice()) {
        sampleRate_ = dev->getCurrentSampleRate();
        blockSize_ = dev->getCurrentBufferSizeSamples();
        graph_.prepareToPlay(sampleRate_, blockSize_);
    }

    return listAudioDevices();
}

bool AudioHostEngine::runSelfTest(std::string& summaryOut) {
    const int numFormats = formatManager_.getNumFormats();
    std::string fmtList;
    for (int i = 0; i < numFormats; ++i) {
        if (i > 0) fmtList += ",";
        fmtList += formatManager_.getFormat(i)->getName().toStdString();
    }
    summaryOut = "HEXA_NATIVE_HOST_SELF_TEST_OK formats=" + fmtList +
                 " graphNodes=" + std::to_string(graph_.getNumNodes());
    return numFormats > 0 && graph_.getNumNodes() >= 2;
}

} // namespace hexa
