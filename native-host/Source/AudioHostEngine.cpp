#include "AudioHostEngine.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <set>
#include <sstream>
#include <thread>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <objbase.h>
#include <windows.h>
#endif

namespace hexa {

namespace {

int64_t nowMs() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::system_clock::now().time_since_epoch())
        .count();
}

struct ScopedComMta {
    bool didInit = false;
    ScopedComMta() noexcept {
#if defined(_WIN32)
        const HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        if (hr == S_OK || hr == S_FALSE) {
            didInit = true;
        }
#endif
    }
    ~ScopedComMta() noexcept {
#if defined(_WIN32)
        if (didInit) {
            CoUninitialize();
        }
#endif
    }
};

uintptr_t parseHexPointer(const std::string& hexStr) noexcept {
    if (hexStr.empty()) return 0;
    try {
        return static_cast<uintptr_t>(std::stoull(hexStr, nullptr, 16));
    } catch (...) {
        return 0;
    }
}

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

inline float sanitizeSample(float s) noexcept {
    if (!std::isfinite(s)) return 0.0f;
    // Flush sub-normal tail values below -140 dBFS cleanly
    if (std::fabs(s) < 1.0e-7f) return 0.0f;
    return std::clamp(s, -4.0f, 4.0f);
}

int driverTypeRank(const juce::String& name) noexcept {
    if (name.equalsIgnoreCase("ASIO")) return 0;
    if (name.containsIgnoreCase("Exclusive")) return 1;
    if (name.equalsIgnoreCase("CoreAudio")) return 2;
    if (name.equalsIgnoreCase("Windows Audio")) return 3;
    if (name.equalsIgnoreCase("DirectSound")) return 4;
    return 5;
}

#if defined(_MSC_VER)
  #define HEXA_NOINLINE __declspec(noinline)
#elif defined(__GNUC__) || defined(__clang__)
  #define HEXA_NOINLINE __attribute__((noinline))
#else
  #define HEXA_NOINLINE
#endif

struct ScopedFlagGuard {
    std::atomic<bool>& flag;
    bool prev = false;
    explicit ScopedFlagGuard(std::atomic<bool>& f) noexcept : flag(f) {
        prev = flag.exchange(true, std::memory_order_acq_rel);
    }
    ~ScopedFlagGuard() noexcept {
        flag.store(prev, std::memory_order_release);
    }
    ScopedFlagGuard(const ScopedFlagGuard&) = delete;
    ScopedFlagGuard& operator=(const ScopedFlagGuard&) = delete;
};

HEXA_NOINLINE void callScanDeviceType(juce::AudioIODeviceType* type) {
    if (!type) return;
    try {
        type->scanForDevices();
    } catch (...) {}
}

HEXA_NOINLINE void callSetCurrentAudioDeviceType(juce::AudioDeviceManager* mgr,
                                                const char* typeUtf8,
                                                bool treatAsChosen) {
    if (!mgr || !typeUtf8) return;
    try {
        mgr->setCurrentAudioDeviceType(juce::String::fromUTF8(typeUtf8), treatAsChosen);
    } catch (...) {}
}

HEXA_NOINLINE void callSetAudioDeviceSetup(juce::AudioDeviceManager* mgr,
                                           const juce::AudioDeviceManager::AudioDeviceSetup* setup,
                                           bool treatAsChosen,
                                           char* errBuf,
                                           size_t errCap) {
    if (errBuf && errCap > 0) errBuf[0] = '\0';
    if (!mgr || !setup) return;
    try {
        const juce::String err = mgr->setAudioDeviceSetup(*setup, treatAsChosen);
        if (err.isNotEmpty() && errBuf && errCap > 0) {
            err.copyToUTF8(errBuf, static_cast<int>(errCap));
        }
    } catch (const std::exception& e) {
        if (errBuf && errCap > 0) {
            std::snprintf(errBuf, errCap, "%s", e.what());
        }
    } catch (...) {
        if (errBuf && errCap > 0) {
            std::snprintf(errBuf, errCap, "Unknown C++ driver exception");
        }
    }
}

HEXA_NOINLINE void callCloseAudioDevice(juce::AudioDeviceManager* mgr) {
    if (!mgr) return;
    try {
        mgr->closeAudioDevice();
    } catch (...) {}
}

HEXA_NOINLINE void callShowControlPanel(juce::AudioIODevice* dev, bool* openedOut) {
    if (openedOut) *openedOut = false;
    if (!dev) return;
    try {
        const bool ok = dev->showControlPanel();
        if (openedOut) *openedOut = ok;
    } catch (...) {
        if (openedOut) *openedOut = false;
    }
}

bool sehScanDeviceType(juce::AudioIODeviceType* type, unsigned long* codeOut = nullptr) noexcept {
    if (codeOut) *codeOut = 0;
    if (!type) return false;
#if defined(_WIN32) && defined(_MSC_VER)
    __try {
        callScanDeviceType(type);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        if (codeOut) *codeOut = GetExceptionCode();
        return false;
    }
#else
    callScanDeviceType(type);
    return true;
#endif
}

bool sehSetCurrentAudioDeviceType(juce::AudioDeviceManager* mgr,
                                  const char* typeUtf8,
                                  bool treatAsChosen,
                                  unsigned long* codeOut = nullptr) noexcept {
    if (codeOut) *codeOut = 0;
    if (!mgr || !typeUtf8) return false;
#if defined(_WIN32) && defined(_MSC_VER)
    __try {
        callSetCurrentAudioDeviceType(mgr, typeUtf8, treatAsChosen);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        if (codeOut) *codeOut = GetExceptionCode();
        return false;
    }
#else
    callSetCurrentAudioDeviceType(mgr, typeUtf8, treatAsChosen);
    return true;
#endif
}

bool sehSetAudioDeviceSetup(juce::AudioDeviceManager* mgr,
                            const juce::AudioDeviceManager::AudioDeviceSetup* setup,
                            bool treatAsChosen,
                            char* errBuf,
                            size_t errCap,
                            unsigned long* codeOut = nullptr) noexcept {
    if (codeOut) *codeOut = 0;
    if (errBuf && errCap > 0) errBuf[0] = '\0';
    if (!mgr || !setup) return false;
#if defined(_WIN32) && defined(_MSC_VER)
    __try {
        callSetAudioDeviceSetup(mgr, setup, treatAsChosen, errBuf, errCap);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        if (codeOut) *codeOut = GetExceptionCode();
        return false;
    }
#else
    callSetAudioDeviceSetup(mgr, setup, treatAsChosen, errBuf, errCap);
    return true;
#endif
}

bool sehCloseAudioDevice(juce::AudioDeviceManager* mgr, unsigned long* codeOut = nullptr) noexcept {
    if (codeOut) *codeOut = 0;
    if (!mgr) return false;
#if defined(_WIN32) && defined(_MSC_VER)
    __try {
        callCloseAudioDevice(mgr);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        if (codeOut) *codeOut = GetExceptionCode();
        return false;
    }
#else
    callCloseAudioDevice(mgr);
    return true;
#endif
}

bool sehShowControlPanel(juce::AudioIODevice* dev, bool* openedOut, unsigned long* codeOut = nullptr) noexcept {
    if (codeOut) *codeOut = 0;
    if (openedOut) *openedOut = false;
    if (!dev) return false;
#if defined(_WIN32) && defined(_MSC_VER)
    __try {
        callShowControlPanel(dev, openedOut);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        if (codeOut) *codeOut = GetExceptionCode();
        return false;
    }
#else
    callShowControlPanel(dev, openedOut);
    return true;
#endif
}

std::string formatSehCode(unsigned long code) {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "0x%08lX", code);
    return std::string(buf);
}

int scoreAudioDeviceCandidate(const juce::String& candidate,
                              const juce::String& hint,
                              bool isDefault) {
    int score = isDefault ? 5 : 0;
    const juce::String candLower = candidate.toLowerCase();

    if (hint.isNotEmpty()) {
        juce::String cleaned = hint.toLowerCase();
        cleaned = cleaned.replace("default - ", " ")
                         .replace("speakers", " ")
                         .replace("headphones", " ")
                         .replace("headphone", " ")
                         .replace("line out", " ")
                         .replace("audio", " ")
                         .replace("(", " ")
                         .replace(")", " ")
                         .replace("-", " ");
        juce::StringArray tokens;
        tokens.addTokens(cleaned, " \t,./", "");
        tokens.removeEmptyStrings();
        for (const auto& tok : tokens) {
            if (tok.length() < 2) continue;
            if (candLower.contains(tok)) {
                score += (tok == "usb" || tok == "thunderbolt") ? 35 : 100;
            } else if (tok == "usb" && candLower.contains("thunderbolt")) {
                score -= 25;
            }
        }
    }

    if (candLower.contains("flexasio")) score += 45;
    else if (candLower.contains("asio4all")) score += 40;
    else if (candLower.contains("wasapi")) score += 30;
    if (candLower.contains("usb")) score += 15;

    return score;
}

} // namespace

// ============================================================================
// DiskRecorderThread (Lock-Free Ring Buffer -> Background Low-Priority WAV Writer)
// ============================================================================
DiskRecorderThread::DiskRecorderThread()
    : juce::Thread("HexaDiskRecorder"),
      fifo_(kRingCapacity),
      ringL_(kRingCapacity, 0.0f),
      ringR_(kRingCapacity, 0.0f),
      drainL_(8192, 0.0f),
      drainR_(8192, 0.0f) {}

DiskRecorderThread::~DiskRecorderThread() {
    stopRecording();
}

bool DiskRecorderThread::startRecording(const juce::File& targetFile, double sampleRate, int numChannels) {
    stopRecording();

    const int ch = std::clamp(numChannels, 1, 2);
    const double sr = sampleRate >= 8000.0 ? sampleRate : 48000.0;
    targetFile.getParentDirectory().createDirectory();

    juce::WavAudioFormat wavFormat;
    auto stream = targetFile.createOutputStream();
    if (!stream) return false;

    std::unique_ptr<juce::AudioFormatWriter> writer(
        wavFormat.createWriterFor(stream.release(), sr, static_cast<unsigned int>(ch), 24, {}, 0));
    if (!writer) return false;

    {
        std::lock_guard<std::mutex> lock(writerMutex_);
        currentFile_ = targetFile;
        writer_ = std::move(writer);
    }

    fifo_.reset();
    recordedSamples_.store(0, std::memory_order_relaxed);
    activeChannels_.store(ch, std::memory_order_relaxed);
    recording_.store(true, std::memory_order_release);

    startThread(juce::Thread::Priority::low);
    return true;
}

juce::File DiskRecorderThread::stopRecording() {
    const bool wasRecording = recording_.exchange(false, std::memory_order_acq_rel);
    if (isThreadRunning()) {
        signalThreadShouldExit();
        waitForThreadToExit(3000);
    }

    std::lock_guard<std::mutex> lock(writerMutex_);
    if (writer_) {
        const int avail = fifo_.getNumReady();
        if (avail > 0) {
            int remaining = avail;
            while (remaining > 0) {
                const int chunk = std::min(remaining, static_cast<int>(drainL_.size()));
                int s1 = 0, n1 = 0, s2 = 0, n2 = 0;
                fifo_.prepareToRead(chunk, s1, n1, s2, n2);
                const int total = n1 + n2;
                if (total <= 0) break;
                if (n1 > 0) {
                    std::copy_n(ringL_.data() + s1, n1, drainL_.data());
                    std::copy_n(ringR_.data() + s1, n1, drainR_.data());
                }
                if (n2 > 0) {
                    std::copy_n(ringL_.data() + s2, n2, drainL_.data() + n1);
                    std::copy_n(ringR_.data() + s2, n2, drainR_.data() + n1);
                }
                fifo_.finishedRead(total);
                const float* chans[2] = { drainL_.data(), drainR_.data() };
                writer_->writeFromFloatArrays(chans, activeChannels_.load(std::memory_order_relaxed), total);
                remaining -= total;
            }
        }
        writer_.reset();
    }
    return wasRecording ? currentFile_ : juce::File();
}

void DiskRecorderThread::pushAudio(const float* left, const float* right, int numFrames) noexcept {
    if (!recording_.load(std::memory_order_acquire) || numFrames <= 0) return;

    int s1 = 0, n1 = 0, s2 = 0, n2 = 0;
    fifo_.prepareToWrite(numFrames, s1, n1, s2, n2);
    if (n1 + n2 <= 0) return;

    if (n1 > 0) {
        if (left) std::copy_n(left, n1, ringL_.data() + s1);
        else std::fill_n(ringL_.data() + s1, n1, 0.0f);
        if (right) std::copy_n(right, n1, ringR_.data() + s1);
        else if (left) std::copy_n(left, n1, ringR_.data() + s1);
        else std::fill_n(ringR_.data() + s1, n1, 0.0f);
    }
    if (n2 > 0) {
        if (left) std::copy_n(left + n1, n2, ringL_.data() + s2);
        else std::fill_n(ringL_.data() + s2, n2, 0.0f);
        if (right) std::copy_n(right + n1, n2, ringR_.data() + s2);
        else if (left) std::copy_n(left + n1, n2, ringR_.data() + s2);
        else std::fill_n(ringR_.data() + s2, n2, 0.0f);
    }
    fifo_.finishedWrite(n1 + n2);
    recordedSamples_.fetch_add(n1 + n2, std::memory_order_relaxed);
}

void DiskRecorderThread::run() {
    ScopedComMta comGuard;
    while (!threadShouldExit()) {
        const int avail = fifo_.getNumReady();
        if (avail <= 0) {
            wait(8);
            continue;
        }
        const int chunk = std::min(avail, static_cast<int>(drainL_.size()));
        int s1 = 0, n1 = 0, s2 = 0, n2 = 0;
        fifo_.prepareToRead(chunk, s1, n1, s2, n2);
        const int total = n1 + n2;
        if (total <= 0) {
            wait(4);
            continue;
        }
        if (n1 > 0) {
            std::copy_n(ringL_.data() + s1, n1, drainL_.data());
            std::copy_n(ringR_.data() + s1, n1, drainR_.data());
        }
        if (n2 > 0) {
            std::copy_n(ringL_.data() + s2, n2, drainL_.data() + n1);
            std::copy_n(ringR_.data() + s2, n2, drainR_.data() + n1);
        }
        fifo_.finishedRead(total);

        std::lock_guard<std::mutex> lock(writerMutex_);
        if (writer_) {
            const float* chans[2] = { drainL_.data(), drainR_.data() };
            writer_->writeFromFloatArrays(chans, activeChannels_.load(std::memory_order_relaxed), total);
        }
    }
}

// ============================================================================
// PluginEditorWindow (Native VST3 / VST2 / AU Window on JUCE Message Thread)
// ============================================================================
PluginEditorWindow::PluginEditorWindow(const juce::String& title,
                                       juce::AudioProcessorEditor* editor,
                                       std::function<void()> onClosed,
                                       uintptr_t parentHwnd)
    : juce::DocumentWindow(title,
                           juce::Colour(0xff14171c),
                           juce::DocumentWindow::minimiseButton | juce::DocumentWindow::closeButton),
      onClosed_(std::move(onClosed)) {
    setUsingNativeTitleBar(true);
    setContentOwned(editor, true);
    setResizable(editor != nullptr && editor->isResizable(), false);
    centreWithSize(getWidth(), getHeight());
    setVisible(true);

#if defined(_WIN32)
    if (parentHwnd != 0) {
        if (auto* peer = getPeer()) {
            HWND childHwnd = reinterpret_cast<HWND>(peer->getNativeHandle());
            HWND ownerHwnd = reinterpret_cast<HWND>(parentHwnd);
            if (childHwnd && IsWindow(childHwnd) && ownerHwnd && IsWindow(ownerHwnd)) {
                SetWindowLongPtrW(childHwnd, GWLP_HWNDPARENT, reinterpret_cast<LONG_PTR>(ownerHwnd));
            }
        }
    }
#else
    (void)parentHwnd;
#endif

    toFront(true);
    juce::Component::SafePointer<PluginEditorWindow> safeThis(this);
    juce::Timer::callAfterDelay(120, [safeThis]() {
        if (safeThis != nullptr) {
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
// AudioHostEngine (Single Source of Truth + ASIO Reset Sync + RT VST Callback)
// ============================================================================
AudioHostEngine::AudioHostEngine()
    : rtAudioBuffer_(kMaxRtChannels, kMaxRtBlockSize) {
    formatManager_.addDefaultFormats();
    rtAudioBuffer_.clear();
    rtMidiBuffer_.ensureSize(4096);
    for (auto& slot : liveTrackSlots_) {
        slot.store(nullptr, std::memory_order_relaxed);
    }
}

AudioHostEngine::~AudioHostEngine() {
    shutdown();
}

void AudioHostEngine::setEventEmitter(std::function<void(const nlohmann::json&)> emitter) {
    std::lock_guard<std::mutex> lock(diagMutex_);
    eventEmitter_ = std::move(emitter);
}

void AudioHostEngine::emitEvent(const nlohmann::json& payload) {
    std::function<void(const nlohmann::json&)> emitterCopy;
    {
        std::lock_guard<std::mutex> lock(diagMutex_);
        emitterCopy = eventEmitter_;
    }
    if (emitterCopy) {
        emitterCopy(payload);
    }
}

void AudioHostEngine::appendDiagnostic(const std::string& category, const std::string& message) {
    const DiagnosticLogEntry entry{ nowMs(), category, message };
    std::fprintf(stderr, "[HexaNativeHost][%s] %s\n", category.c_str(), message.c_str());
    std::fflush(stderr);

    std::function<void(const nlohmann::json&)> emitterCopy;
    {
        std::lock_guard<std::mutex> lock(diagMutex_);
        diagnostics_.push_back(entry);
        while (diagnostics_.size() > 80) {
            diagnostics_.pop_front();
        }
        emitterCopy = eventEmitter_;
    }
    if (emitterCopy) {
        emitterCopy({
            { "event", "diagnostic" },
            { "timestampMs", entry.timestampMs },
            { "category", entry.category },
            { "message", entry.message }
        });
    }
}

nlohmann::json AudioHostEngine::getDiagnostics() const {
    nlohmann::json entries = nlohmann::json::array();
    std::lock_guard<std::mutex> lock(diagMutex_);
    for (const auto& d : diagnostics_) {
        entries.push_back({
            { "timestampMs", d.timestampMs },
            { "category", d.category },
            { "message", d.message }
        });
    }
    return { { "ok", true }, { "entries", entries } };
}

bool AudioHostEngine::initializeAudio(std::string& errorOut) {
    (void)errorOut;
    std::lock_guard<std::mutex> lock(engineMutex_);
    if (audioInitialized_) return true;

    if (!changeListenerAttached_.exchange(true, std::memory_order_acq_rel)) {
        deviceManager_.addChangeListener(this);
    }

    sampleRate_ = 48000.0;
    blockSize_ = 128;
    requestedSampleRate_ = 48000.0;
    requestedBufferSize_ = 128;
    audioInitialized_ = true;
    return true;
}

void AudioHostEngine::shutdown() {
    if (aliveFlag_) {
        aliveFlag_->store(false, std::memory_order_release);
    }
    diskRecorder_.stopRecording();

    for (auto& slot : liveTrackSlots_) {
        slot.store(nullptr, std::memory_order_release);
    }

    std::map<int, std::shared_ptr<HostedPluginEntry>> toDestroy;
    {
        std::lock_guard<std::mutex> lock(engineMutex_);
        toDestroy.swap(instances_);
        if (changeListenerAttached_.exchange(false, std::memory_order_acq_rel)) {
            deviceManager_.removeChangeListener(this);
        }
        if (callbackAttached_.exchange(false, std::memory_order_acq_rel)) {
            deviceManager_.removeAudioCallback(this);
        }
        if (audioInitialized_) {
            sehCloseAudioDevice(&deviceManager_, nullptr);
            audioInitialized_ = false;
        }
    }

    for (auto& kv : toDestroy) {
        if (!kv.second) continue;
        kv.second->retiring.store(true, std::memory_order_release);
        kv.second->editorWindow.reset();
        std::lock_guard<std::mutex> procLock(kv.second->processMutex);
        if (kv.second->processor) {
            kv.second->processor->releaseResources();
            kv.second->processor.reset();
        }
    }
}

void AudioHostEngine::ensurePreferredDriverType() {
    const auto& rawTypes = deviceManager_.getAvailableDeviceTypes();
    juce::AudioIODeviceType* best = nullptr;
    int bestRank = 99;
    for (auto* t : rawTypes) {
        if (!t) continue;
        const int r = driverTypeRank(t->getTypeName());
        if (r < bestRank) {
            bestRank = r;
            best = t;
        }
    }
    if (best != nullptr && deviceManager_.getCurrentAudioDeviceType() != best->getTypeName()) {
        sehSetCurrentAudioDeviceType(&deviceManager_, best->getTypeName().toRawUTF8(), false, nullptr);
    }
}

bool AudioHostEngine::negotiatePluginBusLayout(juce::AudioPluginInstance* proc, int& outInCh, int& outOutCh) {
    if (!proc) return false;

    const auto currentLayout = proc->getBusesLayout();
    const bool hasInputBus = proc->getBusCount(true) > 0;
    const bool hasOutputBus = proc->getBusCount(false) > 0;

    if (!hasOutputBus) {
        outInCh = 0;
        outOutCh = 0;
        return false;
    }

    struct Candidate {
        juce::AudioChannelSet inSet;
        juce::AudioChannelSet outSet;
    };
    const std::vector<Candidate> candidates = {
        { juce::AudioChannelSet::stereo(), juce::AudioChannelSet::stereo() },
        { juce::AudioChannelSet::mono(), juce::AudioChannelSet::stereo() },
        { juce::AudioChannelSet::disabled(), juce::AudioChannelSet::stereo() },
        { juce::AudioChannelSet::mono(), juce::AudioChannelSet::mono() },
        { juce::AudioChannelSet::disabled(), juce::AudioChannelSet::mono() },
    };

    bool layoutApplied = false;
    for (const auto& c : candidates) {
        juce::AudioProcessor::BusesLayout attempt = currentLayout;
        if (hasInputBus && attempt.inputBuses.size() > 0) {
            attempt.inputBuses.getReference(0) = c.inSet;
            for (int b = 1; b < attempt.inputBuses.size(); ++b) {
                attempt.inputBuses.getReference(b) = juce::AudioChannelSet::disabled();
            }
        }
        if (attempt.outputBuses.size() > 0) {
            attempt.outputBuses.getReference(0) = c.outSet;
            for (int b = 1; b < attempt.outputBuses.size(); ++b) {
                attempt.outputBuses.getReference(b) = juce::AudioChannelSet::disabled();
            }
        }
        if (proc->checkBusesLayoutSupported(attempt)) {
            if (proc->setBusesLayout(attempt)) {
                layoutApplied = true;
                break;
            }
        }
    }

    if (!layoutApplied) {
        // Fallback: keep plugin's default buses if all explicit main-bus candidates failed
        proc->enableAllBuses();
    }

    outInCh = proc->getTotalNumInputChannels();
    outOutCh = proc->getTotalNumOutputChannels();
    return outOutCh > 0;
}

void AudioHostEngine::reprepareAllPlugins(double newSr, int newBs, const char* reason) {
    reprepareScheduled_.store(false, std::memory_order_release);
    if (newSr <= 1000.0 || newBs <= 0) return;

    std::vector<std::shared_ptr<HostedPluginEntry>> entries;
    {
        std::lock_guard<std::mutex> lock(engineMutex_);
        sampleRate_ = newSr;
        blockSize_ = newBs;
        entries.reserve(instances_.size());
        for (const auto& kv : instances_) {
            if (kv.second) entries.push_back(kv.second);
        }
    }

    for (const auto& entry : entries) {
        const bool wasLive = entry->liveEnabled.exchange(false, std::memory_order_acq_rel);
        if (wasLive) {
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }

        std::lock_guard<std::mutex> procLock(entry->processMutex);
        if (entry->processor) {
            entry->processor->suspendProcessing(true);
            entry->processor->releaseResources();
            int inCh = entry->negotiatedInChannels.load(std::memory_order_relaxed);
            int outCh = entry->negotiatedOutChannels.load(std::memory_order_relaxed);
            negotiatePluginBusLayout(entry->processor.get(), inCh, outCh);
            entry->negotiatedInChannels.store(inCh, std::memory_order_relaxed);
            entry->negotiatedOutChannels.store(outCh, std::memory_order_relaxed);

            entry->processor->setRateAndBufferSizeDetails(newSr, newBs);
            entry->processor->prepareToPlay(newSr, newBs);
            entry->processor->suspendProcessing(false);

            entry->preparedSampleRate = newSr;
            entry->preparedBlockSize = newBs;
            entry->preparedSampleRateAtomic.store(newSr, std::memory_order_release);
            entry->preparedBlockSizeAtomic.store(newBs, std::memory_order_release);
            entry->needsReprepare.store(false, std::memory_order_release);
            entry->latencySamples.store(std::max(0, entry->processor->getLatencySamples()), std::memory_order_relaxed);

            const int scratchCh = std::max(2, std::max(inCh, outCh));
            const int scratchSamples = std::max(newBs, 512);
            if (entry->scratchBuf.getNumChannels() < scratchCh || entry->scratchBuf.getNumSamples() < scratchSamples) {
                entry->scratchBuf.setSize(scratchCh, scratchSamples, false, true, false);
            }
            if (static_cast<int>(entry->outScratchL.size()) < scratchSamples) {
                entry->outScratchL.assign(static_cast<size_t>(scratchSamples), 0.0f);
                entry->outScratchR.assign(static_cast<size_t>(scratchSamples), 0.0f);
            }
        }
        if (wasLive) {
            entry->liveEnabled.store(true, std::memory_order_release);
        }
    }

    if (!entries.empty()) {
        std::ostringstream oss;
        oss << "Re-prepared " << entries.size() << " plugin(s) to SR=" << static_cast<int>(newSr)
            << "Hz BS=" << newBs << " (" << (reason ? reason : "sync") << ")";
        appendDiagnostic("RESYNC", oss.str());
    }
}

void AudioHostEngine::changeListenerCallback(juce::ChangeBroadcaster* source) {
    if (source != &deviceManager_ ||
        suppressChangeCallback_.load(std::memory_order_acquire) ||
        !audioInitialized_) {
        return;
    }

    auto* activeDev = deviceManager_.getCurrentAudioDevice();
    if (!activeDev) {
        appendDiagnostic("RESET", "Audio device stopped / disconnected via driver reset.");
        emitEvent({
            { "event", "device_reset" },
            { "device", listAudioDevices() }
        });
        return;
    }

    const double actSr = activeDev->getCurrentSampleRate();
    const int actBs = activeDev->getCurrentBufferSizeSamples();
    const int inLat = activeDev->getInputLatencyInSamples();
    const int outLat = activeDev->getOutputLatencyInSamples();
    const int inCh = activeDev->getActiveInputChannels().countNumberOfSetBits();
    const int outCh = activeDev->getActiveOutputChannels().countNumberOfSetBits();

    rtSampleRate_.store(actSr > 0.0 ? actSr : 48000.0, std::memory_order_relaxed);
    rtBlockSize_.store(actBs > 0 ? actBs : 128, std::memory_order_relaxed);
    rtInputLatency_.store(inLat, std::memory_order_relaxed);
    rtOutputLatency_.store(outLat, std::memory_order_relaxed);
    rtNumInChannels_.store(inCh, std::memory_order_relaxed);
    rtNumOutChannels_.store(outCh, std::memory_order_relaxed);

    reprepareAllPlugins(actSr, actBs, "ASIO/Device control-panel reset");

    std::ostringstream oss;
    oss << "Hardware change/reset type=" << activeDev->getTypeName().toStdString()
        << " dev=\"" << activeDev->getName().toStdString() << "\""
        << " reqSR=" << static_cast<int>(requestedSampleRate_) << " actSR=" << static_cast<int>(actSr)
        << " reqBS=" << requestedBufferSize_ << " actBS=" << actBs
        << " ch=" << inCh << "/" << outCh
        << " inLat=" << inLat << " outLat=" << outLat;
    appendDiagnostic("RESET", oss.str());

    emitEvent({
        { "event", "device_reset" },
        { "device", listAudioDevices() }
    });
}

// ----------------------------------------------------------------------------
// Real-Time Hardware Audio Callback (ZERO allocations, ZERO locks, ZERO IPC)
// ----------------------------------------------------------------------------
void AudioHostEngine::audioDeviceAboutToStart(juce::AudioIODevice* device) {
    if (!device) return;
    const double sr = device->getCurrentSampleRate();
    const int bs = device->getCurrentBufferSizeSamples();
    const int inLat = device->getInputLatencyInSamples();
    const int outLat = device->getOutputLatencyInSamples();
    const int inCh = device->getActiveInputChannels().countNumberOfSetBits();
    const int outCh = device->getActiveOutputChannels().countNumberOfSetBits();

    rtSampleRate_.store(sr > 0.0 ? sr : 48000.0, std::memory_order_relaxed);
    rtBlockSize_.store(bs > 0 ? bs : 128, std::memory_order_relaxed);
    rtInputLatency_.store(inLat, std::memory_order_relaxed);
    rtOutputLatency_.store(outLat, std::memory_order_relaxed);
    rtNumInChannels_.store(inCh, std::memory_order_relaxed);
    rtNumOutChannels_.store(outCh, std::memory_order_relaxed);

    if (bs > rtAudioBuffer_.getNumSamples()) {
        rtAudioBuffer_.setSize(kMaxRtChannels, std::min(kMaxRtBlockSize, bs), false, true, true);
    }
    rtAudioBuffer_.clear();

    bool anyMismatch = false;
    for (auto& slot : liveTrackSlots_) {
        if (auto* entry = slot.load(std::memory_order_acquire)) {
            if (std::abs(entry->preparedSampleRateAtomic.load(std::memory_order_relaxed) - sr) > 1.0 ||
                bs > entry->preparedBlockSizeAtomic.load(std::memory_order_relaxed)) {
                entry->needsReprepare.store(true, std::memory_order_release);
                anyMismatch = true;
            }
        }
    }
    if (anyMismatch && !reprepareScheduled_.exchange(true, std::memory_order_acq_rel)) {
        auto alive = aliveFlag_;
        juce::MessageManager::callAsync([this, alive, sr, bs]() {
            if (!alive->load(std::memory_order_acquire)) return;
            reprepareAllPlugins(sr, bs, "audioDeviceAboutToStart");
        });
    }

    std::fprintf(stderr,
        "[HexaNativeHost] Callback started type=%s dev=\"%s\" actSR=%.0f actBS=%d inCh=%d outCh=%d inLat=%d outLat=%d\n",
        device->getTypeName().toRawUTF8(),
        device->getName().toRawUTF8(),
        sr, bs, inCh, outCh, inLat, outLat);
    std::fflush(stderr);
}

void AudioHostEngine::audioDeviceStopped() {
    rtPeakInL_.store(0.0f, std::memory_order_relaxed);
    rtPeakInR_.store(0.0f, std::memory_order_relaxed);
    rtPeakOutL_.store(0.0f, std::memory_order_relaxed);
    rtPeakOutR_.store(0.0f, std::memory_order_relaxed);
}

void AudioHostEngine::audioDeviceIOCallbackWithContext(const float* const* inputChannelData,
                                                       int numInputChannels,
                                                       float* const* outputChannelData,
                                                       int numOutputChannels,
                                                       int numSamples,
                                                       const juce::AudioIODeviceCallbackContext&) {
    juce::ScopedNoDenormals noDenormals;

    if (numSamples <= 0) return;
    const int n = std::min(numSamples, rtAudioBuffer_.getNumSamples());
    const double cbSr = rtSampleRate_.load(std::memory_order_relaxed);

    // Clear hardware outputs first so disabled/idle/bypassed paths stay silent
    for (int ch = 0; ch < numOutputChannels; ++ch) {
        if (outputChannelData[ch] != nullptr) {
            std::fill_n(outputChannelData[ch], numSamples, 0.0f);
        }
    }

    const float* rawInL = (numInputChannels > 0 && inputChannelData) ? inputChannelData[0] : nullptr;
    const float* rawInR = (numInputChannels > 1 && inputChannelData) ? inputChannelData[1] : rawInL;

    // Input peak metering (atomic, lock-free)
    float peakInL = 0.0f;
    float peakInR = 0.0f;
    if (rawInL) {
        for (int i = 0; i < n; ++i) {
            const float a = std::fabs(rawInL[i]);
            if (a > peakInL) peakInL = a;
        }
    }
    if (rawInR) {
        for (int i = 0; i < n; ++i) {
            const float a = std::fabs(rawInR[i]);
            if (a > peakInR) peakInR = a;
        }
    }
    rtPeakInL_.store(peakInL, std::memory_order_relaxed);
    rtPeakInR_.store(peakInR, std::memory_order_relaxed);

    // Feed lock-free disk recording ring buffer immediately (pre-FX clean capture)
    if (diskRecorder_.isRecording()) {
        diskRecorder_.pushAudio(rawInL, rawInR, n);
    }

    // Populate pre-allocated working buffer directly from hardware input
    const bool monitorOn = nativeMonitorEnabled_.load(std::memory_order_relaxed);
    float* workL = rtAudioBuffer_.getWritePointer(0);
    float* workR = rtAudioBuffer_.getWritePointer(1);
    if (monitorOn && rawInL) {
        for (int i = 0; i < n; ++i) workL[i] = sanitizeSample(rawInL[i]);
        if (rawInR) {
            for (int i = 0; i < n; ++i) workR[i] = sanitizeSample(rawInR[i]);
        } else {
            std::copy_n(workL, n, workR);
        }
    } else {
        std::fill_n(workL, n, 0.0f);
        std::fill_n(workR, n, 0.0f);
    }
    for (int ch = 2; ch < rtAudioBuffer_.getNumChannels(); ++ch) {
        std::fill_n(rtAudioBuffer_.getWritePointer(ch), n, 0.0f);
    }

    // Process live-monitored / record-armed VSTs directly inside the native audio callback
    // with strict sample-rate, block-size, and channel lock before processBlock().
    bool anyLiveProcessed = false;
    for (int s = 0; s < kMaxLivePlugins; ++s) {
        HostedPluginEntry* entry = liveTrackSlots_[static_cast<size_t>(s)].load(std::memory_order_acquire);
        if (!entry || entry->retiring.load(std::memory_order_acquire)) continue;
        if (!entry->liveEnabled.load(std::memory_order_relaxed)) continue;
        auto* proc = entry->processor.get();
        if (!proc) continue;

        const double prepSr = entry->preparedSampleRateAtomic.load(std::memory_order_acquire);
        const int prepBs = entry->preparedBlockSizeAtomic.load(std::memory_order_acquire);
        if (entry->needsReprepare.load(std::memory_order_acquire) ||
            std::abs(prepSr - cbSr) > 1.0 ||
            n > prepBs) {
            // Mismatch detected: mute/bypass this slot cleanly and request message-thread re-prepare
            entry->needsReprepare.store(true, std::memory_order_release);
            if (!reprepareScheduled_.exchange(true, std::memory_order_acq_rel)) {
                const int bsSnap = rtBlockSize_.load(std::memory_order_relaxed);
                auto alive = aliveFlag_;
                juce::MessageManager::callAsync([this, alive, cbSr, bsSnap]() {
                    if (!alive->load(std::memory_order_acquire)) return;
                    reprepareAllPlugins(cbSr, bsSnap > 0 ? bsSnap : 128, "RT callback SR/BS lock guard");
                });
            }
            continue;
        }

        // Apply queued parameter changes lock-free right before DSP block
        entry->rtParamQueue.applyPending(proc);

        rtMidiBuffer_.clear();
        entry->rtMidiQueue.drainTo(rtMidiBuffer_, n - 1);

        const int negCh = std::max(entry->negotiatedInChannels.load(std::memory_order_relaxed),
                                   entry->negotiatedOutChannels.load(std::memory_order_relaxed));
        const int procCh = std::min(rtAudioBuffer_.getNumChannels(), std::max(2, negCh));
        juce::AudioBuffer<float> view(rtAudioBuffer_.getArrayOfWritePointers(), procCh, n);
        proc->processBlock(view, rtMidiBuffer_);

        // Sanitize intermediate stereo bus immediately so one plugin never poisons downstream slots
        for (int i = 0; i < n; ++i) {
            workL[i] = sanitizeSample(workL[i]);
            workR[i] = sanitizeSample(workR[i]);
        }
        anyLiveProcessed = true;
    }

    if (!monitorOn && !anyLiveProcessed) {
        rtPeakOutL_.store(0.0f, std::memory_order_relaxed);
        rtPeakOutR_.store(0.0f, std::memory_order_relaxed);
        return;
    }

    float peakOutL = 0.0f;
    float peakOutR = 0.0f;
    if (numOutputChannels > 0 && outputChannelData[0] != nullptr) {
        float* outL = outputChannelData[0];
        for (int i = 0; i < n; ++i) {
            const float s = sanitizeSample(workL[i]);
            outL[i] = s;
            const float a = std::fabs(s);
            if (a > peakOutL) peakOutL = a;
        }
    }
    if (numOutputChannels > 1 && outputChannelData[1] != nullptr) {
        float* outR = outputChannelData[1];
        for (int i = 0; i < n; ++i) {
            const float s = sanitizeSample(workR[i]);
            outR[i] = s;
            const float a = std::fabs(s);
            if (a > peakOutR) peakOutR = a;
        }
    } else {
        peakOutR = peakOutL;
    }

    rtPeakOutL_.store(peakOutL, std::memory_order_relaxed);
    rtPeakOutR_.store(peakOutR, std::memory_order_relaxed);
}

int AudioHostEngine::getTotalLivePdcSamples() const noexcept {
    int maxPdc = 0;
    for (const auto& slot : liveTrackSlots_) {
        const HostedPluginEntry* entry = slot.load(std::memory_order_acquire);
        if (!entry || entry->retiring.load(std::memory_order_acquire)) continue;
        if (!entry->liveEnabled.load(std::memory_order_relaxed)) continue;
        const int lat = entry->latencySamples.load(std::memory_order_relaxed);
        if (lat > maxPdc) maxPdc = lat;
    }
    return maxPdc;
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
    double actSr = sampleRate_;
    int actBs = blockSize_;
    if (auto* dev = deviceManager_.getCurrentAudioDevice()) {
        deviceName = dev->getName().toStdString();
        deviceType = dev->getTypeName().toStdString();
        actSr = dev->getCurrentSampleRate();
        actBs = dev->getCurrentBufferSizeSamples();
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
        { "callbackAttached", callbackAttached_.load(std::memory_order_relaxed) },
        { "audioDevice", deviceName },
        { "audioDeviceType", deviceType },
        { "sampleRate", actSr },
        { "blockSize", actBs },
        { "actualSampleRate", actSr },
        { "actualBufferSize", actBs },
        { "requestedSampleRate", requestedSampleRate_ },
        { "requestedBufferSize", requestedBufferSize_ },
        { "pluginPdcSamples", getTotalLivePdcSamples() },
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
                                           int blockSize,
                                           const std::string& initialStateBase64) {
    if (filePath.empty()) {
        return { { "ok", false }, { "error", "Plugin path is empty." } };
    }

    // Single source of truth: if native hardware is active, prepare at live hardware clock/buffer
    double hwSr = 0.0;
    int hwBs = 0;
    if (auto* dev = deviceManager_.getCurrentAudioDevice()) {
        hwSr = dev->getCurrentSampleRate();
        hwBs = dev->getCurrentBufferSizeSamples();
    }

    const double sr = (hwSr > 1000.0) ? hwSr : (sampleRate > 1000.0 ? sampleRate : sampleRate_);
    const int bs = (hwBs >= 16) ? hwBs : std::clamp(blockSize > 0 ? blockSize : blockSize_, 32, 4096);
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
        appendDiagnostic("PLUGIN", "Load failed (unsupported/unrecognized): " + filePath);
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
        const std::string errStr = loadErr.isNotEmpty() ? loadErr.toStdString() : "Failed to instantiate plugin.";
        appendDiagnostic("PLUGIN", "Instantiation failed \"" + desc->name.toStdString() + "\": " + errStr);
        return {
            { "ok", false },
            { "error", errStr }
        };
    }

    // Negotiate explicit Stereo/Mono/Sidechain bus layouts BEFORE prepareToPlay()
    int negotiatedIn = 0;
    int negotiatedOut = 0;
    negotiatePluginBusLayout(plugin.get(), negotiatedIn, negotiatedOut);

    auto entry = std::make_shared<HostedPluginEntry>();
    entry->playHead.update(0.0, sr, 120.0, false);
    plugin->setPlayHead(&entry->playHead);
    plugin->setNonRealtime(false);
    plugin->setRateAndBufferSizeDetails(sr, bs);
    plugin->prepareToPlay(sr, bs);
    plugin->suspendProcessing(false);

    // State restoration MUST happen AFTER prepareToPlay() and bus layout setup
    bool stateRestored = false;
    size_t restoredBytes = 0;
    if (!initialStateBase64.empty()) {
        juce::MemoryOutputStream mos;
        if (juce::Base64::convertFromBase64(mos, juce::String::fromUTF8(initialStateBase64.c_str())) &&
            mos.getDataSize() > 0) {
            restoredBytes = mos.getDataSize();
            plugin->suspendProcessing(true);
            plugin->setStateInformation(mos.getData(), static_cast<int>(restoredBytes));
            plugin->suspendProcessing(false);
            stateRestored = true;
        }
    }

    const int pluginLatency = std::max(0, plugin->getLatencySamples());
    const int scratchCh = std::max(2, std::max(negotiatedIn, negotiatedOut));
    entry->scratchBuf.setSize(scratchCh, std::max(bs, 512), false, true, false);
    entry->scratchMidi.ensureSize(2048);
    entry->outScratchL.assign(static_cast<size_t>(std::max(bs, 512)), 0.0f);
    entry->outScratchR.assign(static_cast<size_t>(std::max(bs, 512)), 0.0f);

    // Pump one silent warmup block with denormals disabled
    {
        juce::ScopedNoDenormals noDenormals;
        entry->scratchBuf.clear();
        entry->scratchMidi.clear();
        juce::AudioBuffer<float> warmView(entry->scratchBuf.getArrayOfWritePointers(), scratchCh, bs);
        plugin->processBlock(warmView, entry->scratchMidi);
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
    entry->preparedSampleRateAtomic.store(sr, std::memory_order_release);
    entry->preparedBlockSizeAtomic.store(bs, std::memory_order_release);
    entry->negotiatedInChannels.store(numInputs, std::memory_order_release);
    entry->negotiatedOutChannels.store(numOutputs, std::memory_order_release);
    entry->needsReprepare.store(false, std::memory_order_release);
    entry->latencySamples.store(pluginLatency, std::memory_order_relaxed);
    entry->processor = std::move(plugin);

    int assignedId = 0;
    {
        std::lock_guard<std::mutex> lock(engineMutex_);
        assignedId = nextInstanceId_++;
        entry->instanceId = assignedId;
        instances_[assignedId] = entry;
    }

    {
        std::ostringstream oss;
        oss << "Loaded \"" << name << "\" fmt=" << fmtName
            << " SR=" << static_cast<int>(sr) << " BS=" << bs
            << " ch=" << numInputs << "/" << numOutputs
            << " PDC=" << pluginLatency
            << (stateRestored ? (" restoredBytes=" + std::to_string(restoredBytes)) : "");
        appendDiagnostic("PLUGIN", oss.str());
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
        { "latencySamples", pluginLatency },
        { "preparedSampleRate", sr },
        { "preparedBlockSize", bs },
        { "stateRestored", stateRestored },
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
        entry->liveEnabled.store(false, std::memory_order_release);
        entry->retiring.store(true, std::memory_order_release);
        for (auto& slot : liveTrackSlots_) {
            HostedPluginEntry* expected = entry.get();
            slot.compare_exchange_strong(expected, nullptr, std::memory_order_acq_rel);
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(15));

        entry->editorWindow.reset();
        std::lock_guard<std::mutex> procLock(entry->processMutex);
        if (entry->processor) {
            entry->processor->releaseResources();
            entry->processor.reset();
        }
        appendDiagnostic("PLUGIN", "Unloaded \"" + entry->name + "\" (id=" + std::to_string(instanceId) + ")");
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
    const float clamped = static_cast<float>(std::clamp(normalizedValue, 0.0, 1.0));
    if (entry->liveEnabled.load(std::memory_order_acquire)) {
        // Queue lock-free when running inside the real-time audio callback
        entry->rtParamQueue.push(paramId, clamped);
        return { { "ok", true }, { "queued", true } };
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
    params.getUnchecked(paramId)->setValueNotifyingHost(clamped);
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::sendMidi(int instanceId, const nlohmann::json& eventsJson) {
    auto entry = findEntry(instanceId);
    if (!entry || !entry->processor) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    if (eventsJson.is_array()) {
        const bool isLive = entry->liveEnabled.load(std::memory_order_acquire);
        for (const auto& ev : eventsJson) {
            const int delta = std::max(0, ev.value("deltaFrames", 0));
            const uint8_t status = static_cast<uint8_t>(std::clamp(ev.value("status", 0), 0, 255));
            const uint8_t data1 = static_cast<uint8_t>(std::clamp(ev.value("data1", 0), 0, 127));
            const uint8_t data2 = static_cast<uint8_t>(std::clamp(ev.value("data2", 0), 0, 127));
            if (isLive) {
                entry->rtMidiQueue.push(LockFreeMidiEvent{ delta, status, data1, data2 });
            } else {
                std::lock_guard<std::mutex> midiLock(entry->midiMutex);
                entry->pendingMidi.addEvent(juce::MidiMessage(status, data1, data2), delta);
            }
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
    juce::ScopedNoDenormals noDenormals;

    auto entry = findEntry(instanceId);
    if (!entry) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }

    if (entry->liveEnabled.load(std::memory_order_acquire)) {
        return { { "ok", true }, { "bypassedToNative", true }, { "frames", 0 } };
    }

    std::lock_guard<std::mutex> procLock(entry->processMutex);
    auto* proc = entry->processor.get();
    if (!proc) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }

    const int n = std::clamp(numFrames, 1, 8192);
    // Strict sample-rate / block-size lock check before processBlock()
    if (entry->needsReprepare.load(std::memory_order_acquire) || n > entry->preparedBlockSize) {
        const double targetSr = entry->preparedSampleRate > 1000.0 ? entry->preparedSampleRate : sampleRate_;
        const int targetBs = std::max(entry->preparedBlockSize, n);
        proc->suspendProcessing(true);
        proc->releaseResources();
        proc->setRateAndBufferSizeDetails(targetSr, targetBs);
        proc->prepareToPlay(targetSr, targetBs);
        proc->suspendProcessing(false);
        entry->preparedSampleRate = targetSr;
        entry->preparedBlockSize = targetBs;
        entry->preparedSampleRateAtomic.store(targetSr, std::memory_order_release);
        entry->preparedBlockSizeAtomic.store(targetBs, std::memory_order_release);
        entry->needsReprepare.store(false, std::memory_order_release);
        entry->latencySamples.store(std::max(0, proc->getLatencySamples()), std::memory_order_relaxed);
    }

    entry->rtParamQueue.applyPending(proc);
    entry->playHead.update(samplePos, entry->preparedSampleRate, bpm, isPlaying);

    const int negCh = std::max(entry->negotiatedInChannels.load(std::memory_order_relaxed),
                               entry->negotiatedOutChannels.load(std::memory_order_relaxed));
    const int numCh = std::max(2, negCh);
    if (entry->scratchBuf.getNumChannels() < numCh || entry->scratchBuf.getNumSamples() < n) {
        entry->scratchBuf.setSize(numCh, n, false, true, false);
    }
    if (static_cast<int>(entry->outScratchL.size()) < n) {
        entry->outScratchL.resize(static_cast<size_t>(n));
        entry->outScratchR.resize(static_cast<size_t>(n));
    }

    juce::AudioBuffer<float> buf(entry->scratchBuf.getArrayOfWritePointers(), numCh, n);
    buf.clear();

    for (int i = 0; i < n && i < static_cast<int>(inL.size()); ++i) {
        buf.setSample(0, i, sanitizeSample(inL[static_cast<size_t>(i)]));
    }
    if (numCh > 1) {
        for (int i = 0; i < n && i < static_cast<int>(inR.size()); ++i) {
            buf.setSample(1, i, sanitizeSample(inR[static_cast<size_t>(i)]));
        }
    }

    entry->scratchMidi.clear();
    {
        std::lock_guard<std::mutex> midiLock(entry->midiMutex);
        entry->scratchMidi.swapWith(entry->pendingMidi);
    }
    if (midiJson.is_array()) {
        for (const auto& ev : midiJson) {
            const int delta = std::clamp(ev.value("deltaFrames", 0), 0, n - 1);
            const uint8_t status = static_cast<uint8_t>(std::clamp(ev.value("status", 0), 0, 255));
            const uint8_t data1 = static_cast<uint8_t>(std::clamp(ev.value("data1", 0), 0, 127));
            const uint8_t data2 = static_cast<uint8_t>(std::clamp(ev.value("data2", 0), 0, 127));
            entry->scratchMidi.addEvent(juce::MidiMessage(status, data1, data2), delta);
        }
    }

    proc->processBlock(buf, entry->scratchMidi);
    entry->latencySamples.store(std::max(0, proc->getLatencySamples()), std::memory_order_relaxed);

    const float* srcL = buf.getReadPointer(0);
    const float* srcR = numCh > 1 ? buf.getReadPointer(1) : srcL;
    for (int i = 0; i < n; ++i) {
        entry->outScratchL[static_cast<size_t>(i)] = sanitizeSample(srcL[i]);
        entry->outScratchR[static_cast<size_t>(i)] = sanitizeSample(srcR[i]);
    }

    if (binaryAudio) {
        const size_t byteLen = static_cast<size_t>(n) * sizeof(float);
        return {
            { "ok", true },
            { "frames", n },
            { "latencySamples", entry->latencySamples.load(std::memory_order_relaxed) },
            { "leftB64", juce::Base64::toBase64(entry->outScratchL.data(), byteLen).toStdString() },
            { "rightB64", juce::Base64::toBase64(entry->outScratchR.data(), byteLen).toStdString() }
        };
    }

    std::vector<float> copyL(entry->outScratchL.begin(), entry->outScratchL.begin() + n);
    std::vector<float> copyR(entry->outScratchR.begin(), entry->outScratchR.begin() + n);
    return {
        { "ok", true },
        { "frames", n },
        { "latencySamples", entry->latencySamples.load(std::memory_order_relaxed) },
        { "left", copyL },
        { "right", copyR }
    };
}

nlohmann::json AudioHostEngine::setLiveTrack(int instanceId, bool enabled, bool monitor) {
    auto entry = findEntry(instanceId);
    if (!entry || !entry->processor) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }

    if (enabled) {
        entry->liveMonitor.store(monitor, std::memory_order_relaxed);
        entry->liveEnabled.store(true, std::memory_order_release);
        bool placed = false;
        for (auto& slot : liveTrackSlots_) {
            if (slot.load(std::memory_order_relaxed) == entry.get()) {
                placed = true;
                break;
            }
        }
        if (!placed) {
            for (auto& slot : liveTrackSlots_) {
                HostedPluginEntry* empty = nullptr;
                if (slot.compare_exchange_strong(empty, entry.get(), std::memory_order_acq_rel)) {
                    placed = true;
                    break;
                }
            }
        }
        if (!placed) {
            entry->liveEnabled.store(false, std::memory_order_release);
            return { { "ok", false }, { "error", "Maximum live native VST slots reached." } };
        }
    } else {
        entry->liveEnabled.store(false, std::memory_order_release);
        entry->liveMonitor.store(false, std::memory_order_relaxed);
        for (auto& slot : liveTrackSlots_) {
            HostedPluginEntry* expected = entry.get();
            slot.compare_exchange_strong(expected, nullptr, std::memory_order_acq_rel);
        }
    }

    return {
        { "ok", true },
        { "instanceId", instanceId },
        { "liveEnabled", entry->liveEnabled.load(std::memory_order_relaxed) },
        { "pluginPdcSamples", getTotalLivePdcSamples() }
    };
}

nlohmann::json AudioHostEngine::setNativeMonitor(bool enabled) {
    nativeMonitorEnabled_.store(enabled, std::memory_order_release);
    return { { "ok", true }, { "monitorEnabled", enabled } };
}

nlohmann::json AudioHostEngine::startNativeRecording(const std::string& filePath) {
    if (filePath.empty()) {
        return { { "ok", false }, { "error", "Recording file path is required." } };
    }
    const double sr = rtSampleRate_.load(std::memory_order_relaxed);
    const int inCh = std::max(1, std::min(2, deviceManager_.getCurrentAudioDevice()
        ? deviceManager_.getCurrentAudioDevice()->getActiveInputChannels().countNumberOfSetBits()
        : 2));
    const bool ok = diskRecorder_.startRecording(juce::File(juce::String::fromUTF8(filePath.c_str())), sr, inCh);
    if (!ok) {
        return { { "ok", false }, { "error", "Could not open native recording WAV file." } };
    }
    return {
        { "ok", true },
        { "filePath", filePath },
        { "sampleRate", sr },
        { "channels", inCh },
        { "inputLatencySamples", rtInputLatency_.load(std::memory_order_relaxed) },
        { "outputLatencySamples", rtOutputLatency_.load(std::memory_order_relaxed) },
        { "pluginPdcSamples", getTotalLivePdcSamples() }
    };
}

nlohmann::json AudioHostEngine::stopNativeRecording() {
    const int64_t frames = diskRecorder_.getRecordedSamples();
    const double sr = rtSampleRate_.load(std::memory_order_relaxed);
    const juce::File outFile = diskRecorder_.stopRecording();
    const int compSamples = rtInputLatency_.load(std::memory_order_relaxed)
                          + rtOutputLatency_.load(std::memory_order_relaxed)
                          + getTotalLivePdcSamples();
    return {
        { "ok", true },
        { "filePath", outFile.getFullPathName().toStdString() },
        { "recordedFrames", frames },
        { "sampleRate", sr },
        { "durationSec", sr > 0.0 ? static_cast<double>(frames) / sr : 0.0 },
        { "latencyCompSamples", compSamples },
        { "latencyCompMs", sr > 0.0 ? (static_cast<double>(compSamples) / sr) * 1000.0 : 0.0 }
    };
}

nlohmann::json AudioHostEngine::getNativeMeters() const {
    return {
        { "ok", true },
        { "inL", rtPeakInL_.load(std::memory_order_relaxed) },
        { "inR", rtPeakInR_.load(std::memory_order_relaxed) },
        { "outL", rtPeakOutL_.load(std::memory_order_relaxed) },
        { "outR", rtPeakOutR_.load(std::memory_order_relaxed) },
        { "monitorEnabled", nativeMonitorEnabled_.load(std::memory_order_relaxed) },
        { "recording", diskRecorder_.isRecording() },
        { "recordedSamples", diskRecorder_.getRecordedSamples() },
        { "pluginPdcSamples", getTotalLivePdcSamples() }
    };
}

nlohmann::json AudioHostEngine::openEditor(int instanceId, const std::string& parentHwndHex) {
    auto entry = findEntry(instanceId);
    if (!entry || !entry->processor) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }

    if (entry->editorWindow != nullptr) {
        entry->editorWindow->setVisible(true);
        entry->editorWindow->toFront(true);
        return {
            { "ok", true },
            { "width", entry->editorWindow->getWidth() },
            { "height", entry->editorWindow->getHeight() }
        };
    }

    if (!entry->processor->hasEditor()) {
        return { { "ok", false }, { "error", "Plugin does not provide a native GUI editor." } };
    }

    auto* editor = entry->processor->createEditor();
    if (!editor) {
        return { { "ok", false }, { "error", "Plugin failed to create its editor window." } };
    }

    const uintptr_t parentHwnd = parseHexPointer(parentHwndHex);
    std::weak_ptr<HostedPluginEntry> weakEntry = entry;
    entry->editorWindow = std::make_unique<PluginEditorWindow>(
        juce::String(entry->name),
        editor,
        [weakEntry]() {
            if (auto locked = weakEntry.lock()) {
                juce::MessageManager::callAsync([locked]() {
                    locked->editorWindow.reset();
                });
            }
        },
        parentHwnd);

    return {
        { "ok", true },
        { "width", entry->editorWindow->getWidth() },
        { "height", entry->editorWindow->getHeight() }
    };
}

nlohmann::json AudioHostEngine::closeEditor(int instanceId) {
    auto entry = findEntry(instanceId);
    if (!entry) {
        return { { "ok", true } };
    }
    entry->editorWindow.reset();
    return { { "ok", true } };
}

nlohmann::json AudioHostEngine::getState(int instanceId) {
    auto entry = findEntry(instanceId);
    if (!entry) {
        return { { "ok", false }, { "stateBase64", "" }, { "byteLength", 0 }, { "error", "Plugin instance not found." } };
    }
    std::lock_guard<std::mutex> procLock(entry->processMutex);
    if (!entry->processor) {
        return { { "ok", false }, { "stateBase64", "" }, { "byteLength", 0 }, { "error", "Plugin instance not found." } };
    }
    juce::MemoryBlock mb;
    entry->processor->getStateInformation(mb);
    const size_t byteLen = mb.getSize();
    const std::string b64 = byteLen > 0 ? juce::Base64::toBase64(mb.getData(), byteLen).toStdString() : "";

    appendDiagnostic("STATE", "Saved state \"" + entry->name + "\" fmt=" + entry->format + " bytes=" + std::to_string(byteLen));
    return {
        { "ok", true },
        { "stateBase64", b64 },
        { "byteLength", static_cast<int>(byteLen) }
    };
}

nlohmann::json AudioHostEngine::setState(int instanceId, const std::string& stateBase64) {
    auto entry = findEntry(instanceId);
    if (!entry) {
        return { { "ok", false }, { "error", "Plugin instance not found." } };
    }
    if (stateBase64.empty()) {
        return { { "ok", false }, { "error", "State payload is empty." } };
    }

    juce::MemoryOutputStream mos;
    if (!juce::Base64::convertFromBase64(mos, juce::String::fromUTF8(stateBase64.c_str()))) {
        appendDiagnostic("STATE", "State decode error \"" + entry->name + "\": invalid Base64");
        return { { "ok", false }, { "error", "Invalid Base64 plugin state." } };
    }
    const size_t byteLen = mos.getDataSize();
    if (byteLen == 0) {
        return { { "ok", false }, { "error", "Decoded state chunk is empty." } };
    }

    const bool wasLive = entry->liveEnabled.exchange(false, std::memory_order_acq_rel);
    if (wasLive) {
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }

    nlohmann::json paramsJson = nlohmann::json::array();
    int updatedLatency = 0;
    {
        std::lock_guard<std::mutex> procLock(entry->processMutex);
        if (!entry->processor) {
            if (wasLive) entry->liveEnabled.store(true, std::memory_order_release);
            return { { "ok", false }, { "error", "Plugin instance not found." } };
        }
        entry->processor->suspendProcessing(true);
        entry->processor->setStateInformation(mos.getData(), static_cast<int>(byteLen));
        entry->processor->suspendProcessing(false);
        updatedLatency = std::max(0, entry->processor->getLatencySamples());
        entry->latencySamples.store(updatedLatency, std::memory_order_relaxed);
        paramsJson = serializePluginParams(entry->processor.get());
    }

    if (wasLive) {
        entry->liveEnabled.store(true, std::memory_order_release);
    }

    appendDiagnostic("STATE", "Restored state \"" + entry->name + "\" fmt=" + entry->format +
                                " bytes=" + std::to_string(byteLen) +
                                " PDC=" + std::to_string(updatedLatency));
    return {
        { "ok", true },
        { "byteLength", static_cast<int>(byteLen) },
        { "latencySamples", updatedLatency },
        { "params", paramsJson }
    };
}

nlohmann::json AudioHostEngine::listAudioDevices() {
    nlohmann::json types = nlohmann::json::array();
    const auto& rawTypes = deviceManager_.getAvailableDeviceTypes();
    std::vector<juce::AudioIODeviceType*> sortedTypes(rawTypes.begin(), rawTypes.end());
    std::sort(sortedTypes.begin(), sortedTypes.end(), [](juce::AudioIODeviceType* a, juce::AudioIODeviceType* b) {
        const int ra = a ? driverTypeRank(a->getTypeName()) : 99;
        const int rb = b ? driverTypeRank(b->getTypeName()) : 99;
        return ra < rb;
    });
    for (auto* type : sortedTypes) {
        if (!type) continue;
        unsigned long sehCode = 0;
        if (!sehScanDeviceType(type, &sehCode)) {
            appendDiagnostic("RESET", "scanForDevices threw driver exception for \"" +
                                          type->getTypeName().toStdString() + "\": " + formatSehCode(sehCode));
            continue;
        }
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
    int actualInputCh = 0;
    int actualOutputCh = 0;
    double activeSampleRate = 0.0;
    int activeBufferSize = 0;

    if (activeDev != nullptr) {
        // Single Source of Truth: read confirmed values directly from active hardware device
        activeSampleRate = activeDev->getCurrentSampleRate();
        activeBufferSize = activeDev->getCurrentBufferSizeSamples();
        hasControlPanel = activeDev->hasControlPanel();
        inputLatencySamples = activeDev->getInputLatencyInSamples();
        outputLatencySamples = activeDev->getOutputLatencyInSamples();
        actualInputCh = activeDev->getActiveInputChannels().countNumberOfSetBits();
        actualOutputCh = activeDev->getActiveOutputChannels().countNumberOfSetBits();
        for (const double sr : activeDev->getAvailableSampleRates()) {
            sampleRates.push_back(sr);
        }
        for (const int bs : activeDev->getAvailableBufferSizes()) {
            bufferSizes.push_back(bs);
        }
    }

    const int pluginPdcSamples = getTotalLivePdcSamples();
    const int totalRtSamples = inputLatencySamples + outputLatencySamples + pluginPdcSamples;
    const double roundTripLatencyMs = activeSampleRate > 0.0
        ? (static_cast<double>(totalRtSamples) / activeSampleRate) * 1000.0
        : 0.0;

    const bool sampleRateMismatch = (activeDev != nullptr && requestedSampleRate_ > 0.0 &&
                                     std::abs(activeSampleRate - requestedSampleRate_) > 1.0);
    const bool bufferSizeMismatch = (activeDev != nullptr && requestedBufferSize_ > 0 &&
                                     activeBufferSize != requestedBufferSize_);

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
        { "deviceOpen", activeDev != nullptr },
        { "currentType", currentTypeName.toStdString() },
        { "currentInput", activeDev ? setup.inputDeviceName.toStdString() : "" },
        { "currentOutput", activeDev ? setup.outputDeviceName.toStdString() : "" },
        { "isExclusive", isExclusive },
        { "isSharedMode", isSharedMode },
        { "callbackAttached", callbackAttached_.load(std::memory_order_relaxed) },
        { "sampleRate", activeSampleRate },
        { "bufferSize", activeBufferSize },
        { "actualSampleRate", activeSampleRate },
        { "actualBufferSize", activeBufferSize },
        { "requestedSampleRate", requestedSampleRate_ },
        { "requestedBufferSize", requestedBufferSize_ },
        { "sampleRateMismatch", sampleRateMismatch },
        { "bufferSizeMismatch", bufferSizeMismatch },
        { "actualInputChannels", actualInputCh },
        { "actualOutputChannels", actualOutputCh },
        { "sampleRates", sampleRates },
        { "bufferSizes", bufferSizes },
        { "hasControlPanel", hasControlPanel },
        { "inputLatencySamples", inputLatencySamples },
        { "outputLatencySamples", outputLatencySamples },
        { "pluginPdcSamples", pluginPdcSamples },
        { "roundTripLatencySamples", totalRtSamples },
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
    ScopedFlagGuard suppressGuard(suppressChangeCallback_);

    juce::String requestedType;
    if (opts.contains("deviceType") && opts["deviceType"].is_string()) {
        requestedType = juce::String::fromUTF8(opts["deviceType"].get<std::string>().c_str()).trim();
    }

    const juce::String prevType = deviceManager_.getCurrentAudioDeviceType();
    if (requestedType.isNotEmpty() && !requestedType.equalsIgnoreCase("auto")) {
        unsigned long typeSeh = 0;
        if (deviceManager_.getCurrentAudioDeviceType() != requestedType) {
            sehCloseAudioDevice(&deviceManager_, nullptr);
            if (!sehSetCurrentAudioDeviceType(&deviceManager_, requestedType.toRawUTF8(), false, &typeSeh)) {
                appendDiagnostic("RESYNC", "setCurrentAudioDeviceType(" + requestedType.toStdString() +
                                               ") SEH fault " + formatSehCode(typeSeh));
            }
        }
    } else {
        ensurePreferredDriverType();
    }

    const juce::String activeType = deviceManager_.getCurrentAudioDeviceType();
    const bool isAsio = activeType.equalsIgnoreCase("ASIO");
    const bool isExclusiveWasapi = activeType.containsIgnoreCase("Exclusive");

    auto setup = deviceManager_.getAudioDeviceSetup();
    const double reqSr = opts.contains("sampleRate") && opts["sampleRate"].is_number()
        ? opts["sampleRate"].get<double>()
        : requestedSampleRate_;
    const int reqBs = opts.contains("bufferSize") && opts["bufferSize"].is_number_integer()
        ? opts["bufferSize"].get<int>()
        : requestedBufferSize_;
    requestedSampleRate_ = reqSr;
    requestedBufferSize_ = reqBs;

    juce::String explicitIn;
    juce::String explicitOut;
    juce::String preferredHint;
    if (opts.contains("inputDevice") && opts["inputDevice"].is_string()) {
        explicitIn = juce::String::fromUTF8(opts["inputDevice"].get<std::string>().c_str()).trim();
        if (explicitIn.equalsIgnoreCase("auto") || explicitIn.equalsIgnoreCase("default")) explicitIn.clear();
    }
    if (opts.contains("outputDevice") && opts["outputDevice"].is_string()) {
        explicitOut = juce::String::fromUTF8(opts["outputDevice"].get<std::string>().c_str()).trim();
        if (explicitOut.equalsIgnoreCase("auto") || explicitOut.equalsIgnoreCase("default")) explicitOut.clear();
    }
    if (opts.contains("preferredDeviceHint") && opts["preferredDeviceHint"].is_string()) {
        preferredHint = juce::String::fromUTF8(opts["preferredDeviceHint"].get<std::string>().c_str()).trim();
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

    juce::StringArray candidateOutputs;
    if (explicitOut.isNotEmpty()) {
        candidateOutputs.add(explicitOut);
    } else if (isAsio || isExclusiveWasapi) {
        if (auto* t = deviceManager_.getCurrentDeviceTypeObject()) {
            unsigned long scanCode = 0;
            if (sehScanDeviceType(t, &scanCode)) {
                const auto outNames = t->getDeviceNames(false);
                const int defIdx = t->getDefaultDeviceIndex(false);
                const juce::String defName = (defIdx >= 0 && defIdx < outNames.size()) ? outNames[defIdx] : juce::String();
                struct RankedCandidate {
                    juce::String name;
                    int score;
                    int index;
                };
                std::vector<RankedCandidate> ranked;
                for (int i = 0; i < outNames.size(); ++i) {
                    const auto& nm = outNames[i];
                    ranked.push_back({ nm, scoreAudioDeviceCandidate(nm, preferredHint, nm == defName), i });
                }
                std::sort(ranked.begin(), ranked.end(), [](const RankedCandidate& a, const RankedCandidate& b) {
                    if (a.score != b.score) return a.score > b.score;
                    return a.index < b.index;
                });
                for (const auto& rc : ranked) {
                    candidateOutputs.add(rc.name);
                }
            } else {
                appendDiagnostic("RESYNC", "Device scan SEH fault on type \"" + activeType.toStdString() +
                                               "\": " + formatSehCode(scanCode));
            }
        }
    }
    if (candidateOutputs.isEmpty()) {
        candidateOutputs.add(explicitOut.isNotEmpty() ? explicitOut : juce::String());
    }

    juce::String lastErr;
    std::vector<std::string> failedNotes;
    bool openedWorkingDevice = false;

    for (const auto& candOut : candidateOutputs) {
        auto attemptSetup = setup;
        if (candOut.isNotEmpty()) {
            attemptSetup.outputDeviceName = candOut;
        }
        if (explicitIn.isNotEmpty()) {
            attemptSetup.inputDeviceName = explicitIn;
        } else if (isAsio) {
            if (attemptSetup.outputDeviceName.isNotEmpty()) {
                attemptSetup.inputDeviceName = attemptSetup.outputDeviceName;
            }
        } else if (isExclusiveWasapi && attemptSetup.inputDeviceName.isEmpty() && attemptSetup.outputDeviceName.isNotEmpty()) {
            attemptSetup.inputDeviceName = juce::String();
        }

        char errBuf[512] = {};
        unsigned long sehCode = 0;
        const bool sehOk = sehSetAudioDeviceSetup(&deviceManager_, &attemptSetup, true, errBuf, sizeof(errBuf), &sehCode);
        juce::String err = sehOk
            ? juce::String::fromUTF8(errBuf)
            : juce::String("Driver threw hardware exception ") + formatSehCode(sehCode);

        auto* dev = deviceManager_.getCurrentAudioDevice();
        const bool needsReopen =
            sehOk && err.isEmpty() &&
            (dev == nullptr ||
             (reqSr > 0.0 && std::abs(dev->getCurrentSampleRate() - reqSr) > 1.0) ||
             dev->getActiveOutputChannels().countNumberOfSetBits() == 0);

        if (needsReopen) {
            std::this_thread::sleep_for(std::chrono::milliseconds(45));
            sehCloseAudioDevice(&deviceManager_, nullptr);
            std::this_thread::sleep_for(std::chrono::milliseconds(25));
            char retryBuf[512] = {};
            unsigned long retrySeh = 0;
            const bool retryOk = sehSetAudioDeviceSetup(&deviceManager_, &attemptSetup, true, retryBuf, sizeof(retryBuf), &retrySeh);
            if (!retryOk) {
                err = juce::String("Driver threw hardware exception on re-open ") + formatSehCode(retrySeh);
            } else {
                const juce::String retryErr = juce::String::fromUTF8(retryBuf);
                if (retryErr.isNotEmpty() && err.isEmpty()) err = retryErr;
            }
            dev = deviceManager_.getCurrentAudioDevice();
        }

        const bool healthy =
            sehOk && err.isEmpty() &&
            dev != nullptr &&
            dev->getCurrentSampleRate() > 0.0 &&
            dev->getActiveOutputChannels().countNumberOfSetBits() > 0;

        if (healthy) {
            setup = attemptSetup;
            openedWorkingDevice = true;
            if (candidateOutputs.size() > 1 && candOut.isNotEmpty()) {
                appendDiagnostic("RESYNC", "Auto-selected working " + activeType.toStdString() +
                                               " device: \"" + candOut.toStdString() + "\"");
            }
            break;
        }

        const std::string candLabel = candOut.isNotEmpty() ? candOut.toStdString() : "<default>";
        const std::string reasonStr = err.isNotEmpty() ? err.toStdString() : "Device reported closed or 0 output channels";
        failedNotes.push_back(candLabel + ": " + reasonStr);
        lastErr = juce::String(reasonStr);
        sehCloseAudioDevice(&deviceManager_, nullptr);
    }

    if (!openedWorkingDevice) {
        std::string summary = "Could not open " + activeType.toStdString() + " audio device";
        if (!failedNotes.empty()) {
            summary += " (" + failedNotes.front();
            if (failedNotes.size() > 1) {
                summary += "; +" + std::to_string(failedNotes.size() - 1) + " more";
            }
            summary += ")";
        } else if (lastErr.isNotEmpty()) {
            summary += ": " + lastErr.toStdString();
        }
        appendDiagnostic("RESYNC", "setAudioDevice failed: " + summary);
        for (const auto& note : failedNotes) {
            appendDiagnostic("RESYNC", "  candidate failed -> " + note);
        }
        rtSampleRate_.store(0.0, std::memory_order_relaxed);
        rtBlockSize_.store(0, std::memory_order_relaxed);
        rtNumInChannels_.store(0, std::memory_order_relaxed);
        rtNumOutChannels_.store(0, std::memory_order_relaxed);

        nlohmann::json res = listAudioDevices();
        res["ok"] = false;
        res["error"] = summary;
        if (prevType != activeType && (requestedType.isEmpty() || requestedType.equalsIgnoreCase("auto"))) {
            sehSetCurrentAudioDeviceType(&deviceManager_, prevType.toRawUTF8(), false, nullptr);
        }
        return res;
    }

    if (!callbackAttached_.exchange(true, std::memory_order_acq_rel)) {
        deviceManager_.addAudioCallback(this);
    }

    auto* dev = deviceManager_.getCurrentAudioDevice();
    double newSr = 0.0;
    int newBs = 0;
    int inLat = 0;
    int outLat = 0;
    int inCh = 0;
    int outCh = 0;
    if (dev != nullptr) {
        newSr = dev->getCurrentSampleRate();
        newBs = dev->getCurrentBufferSizeSamples();
        inLat = dev->getInputLatencyInSamples();
        outLat = dev->getOutputLatencyInSamples();
        inCh = dev->getActiveInputChannels().countNumberOfSetBits();
        outCh = dev->getActiveOutputChannels().countNumberOfSetBits();
    }

    rtSampleRate_.store(newSr > 0.0 ? newSr : 48000.0, std::memory_order_relaxed);
    rtBlockSize_.store(newBs > 0 ? newBs : 128, std::memory_order_relaxed);
    rtInputLatency_.store(inLat, std::memory_order_relaxed);
    rtOutputLatency_.store(outLat, std::memory_order_relaxed);
    rtNumInChannels_.store(inCh, std::memory_order_relaxed);
    rtNumOutChannels_.store(outCh, std::memory_order_relaxed);

    {
        std::ostringstream oss;
        oss << "RE-SYNC type=" << activeType.toStdString()
            << " in=\"" << setup.inputDeviceName.toStdString() << "\""
            << " out=\"" << setup.outputDeviceName.toStdString() << "\""
            << " reqSR=" << static_cast<int>(reqSr) << " actSR=" << static_cast<int>(newSr)
            << " reqBS=" << reqBs << " actBS=" << newBs
            << " ch=" << inCh << "/" << outCh
            << " inLat=" << inLat << " outLat=" << outLat
            << " pdc=" << getTotalLivePdcSamples();
        appendDiagnostic("RESYNC", oss.str());
    }

    const bool changed = (newSr > 0.0 && std::abs(newSr - sampleRate_) > 0.5) || (newBs > 0 && newBs != blockSize_);
    if (newSr > 0.0) sampleRate_ = newSr;
    if (newBs > 0) blockSize_ = newBs;

    if (changed) {
        reprepareAllPlugins(sampleRate_, blockSize_, "RE-SYNC setAudioDevice");
    }

    return listAudioDevices();
}

nlohmann::json AudioHostEngine::openAudioControlPanel() {
    auto* dev = deviceManager_.getCurrentAudioDevice();
    if (dev == nullptr) {
        return { { "ok", false }, { "error", "No active audio device." } };
    }
    if (!dev->hasControlPanel()) {
        return { { "ok", false }, { "error", "Active audio driver does not provide a control panel." } };
    }
    bool opened = false;
    unsigned long sehCode = 0;
    if (!sehShowControlPanel(dev, &opened, &sehCode)) {
        const std::string msg = "Audio driver control panel crashed (" + formatSehCode(sehCode) + ").";
        appendDiagnostic("RESET", msg);
        return { { "ok", false }, { "error", msg } };
    }
    if (!opened) {
        return { { "ok", false }, { "error", "Audio driver failed to open its control panel." } };
    }
    // Re-read confirmed hardware settings after control panel returns (ASIO/driver changes)
    changeListenerCallback(&deviceManager_);
    return listAudioDevices();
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
