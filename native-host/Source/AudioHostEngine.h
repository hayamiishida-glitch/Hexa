#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <nlohmann/json.hpp>

#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace hexa {

class PluginEditorWindow final : public juce::DocumentWindow {
public:
    PluginEditorWindow(const juce::String& title,
                       juce::AudioProcessorEditor* editor,
                       std::function<void()> onClosed,
                       uintptr_t parentHwnd = 0);
    ~PluginEditorWindow() override;

    void closeButtonPressed() override;

private:
    std::function<void()> onClosed_;
    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(PluginEditorWindow)
};

class HexaPlayHead final : public juce::AudioPlayHead {
public:
    void update(double samplePos, double sampleRate, double bpm, bool isPlaying) {
        samplePos_.store(samplePos, std::memory_order_relaxed);
        sampleRate_.store(sampleRate > 1000.0 ? sampleRate : 48000.0, std::memory_order_relaxed);
        bpm_.store(bpm > 1.0 ? bpm : 120.0, std::memory_order_relaxed);
        isPlaying_.store(isPlaying, std::memory_order_relaxed);
    }

    juce::Optional<PositionInfo> getPosition() const override {
        const double sr = sampleRate_.load(std::memory_order_relaxed);
        const double bpm = bpm_.load(std::memory_order_relaxed);
        const double sPos = samplePos_.load(std::memory_order_relaxed);
        const double sec = sPos / sr;
        const double ppq = sec * (bpm / 60.0);

        PositionInfo info;
        info.setBpm(bpm);
        info.setTimeSignature(TimeSignature{ 4, 4 });
        info.setTimeInSamples(static_cast<int64_t>(sPos));
        info.setTimeInSeconds(sec);
        info.setPpqPosition(ppq);
        info.setPpqPositionOfLastBarStart(std::floor(ppq / 4.0) * 4.0);
        info.setIsPlaying(isPlaying_.load(std::memory_order_relaxed));
        info.setIsRecording(false);
        info.setFrameRate(FrameRate().withBaseRate(30));
        return info;
    }

private:
    std::atomic<double> samplePos_{ 0.0 };
    std::atomic<double> sampleRate_{ 48000.0 };
    std::atomic<double> bpm_{ 120.0 };
    std::atomic<bool> isPlaying_{ false };
};

// Lock-free single-producer / single-consumer MIDI event ring buffer
struct LockFreeMidiEvent {
    int deltaFrames = 0;
    uint8_t status = 0;
    uint8_t data1 = 0;
    uint8_t data2 = 0;
};

class LockFreeMidiQueue {
public:
    static constexpr int kCapacity = 1024;

    LockFreeMidiQueue() : fifo_(kCapacity) {}

    bool push(const LockFreeMidiEvent& ev) noexcept {
        int start1 = 0, size1 = 0, start2 = 0, size2 = 0;
        fifo_.prepareToWrite(1, start1, size1, start2, size2);
        if (size1 > 0) {
            ring_[static_cast<size_t>(start1)] = ev;
            fifo_.finishedWrite(1);
            return true;
        }
        return false;
    }

    void drainTo(juce::MidiBuffer& dst, int maxFrame) noexcept {
        int start1 = 0, size1 = 0, start2 = 0, size2 = 0;
        const int avail = fifo_.getNumReady();
        if (avail <= 0) return;
        fifo_.prepareToRead(avail, start1, size1, start2, size2);
        for (int i = 0; i < size1; ++i) {
            const auto& e = ring_[static_cast<size_t>(start1 + i)];
            const int d = (maxFrame > 0 && e.deltaFrames > maxFrame) ? maxFrame : (e.deltaFrames < 0 ? 0 : e.deltaFrames);
            dst.addEvent(juce::MidiMessage(e.status, e.data1, e.data2), d);
        }
        for (int i = 0; i < size2; ++i) {
            const auto& e = ring_[static_cast<size_t>(start2 + i)];
            const int d = (maxFrame > 0 && e.deltaFrames > maxFrame) ? maxFrame : (e.deltaFrames < 0 ? 0 : e.deltaFrames);
            dst.addEvent(juce::MidiMessage(e.status, e.data1, e.data2), d);
        }
        fifo_.finishedRead(size1 + size2);
    }

private:
    juce::AbstractFifo fifo_;
    std::array<LockFreeMidiEvent, kCapacity> ring_{};
};

// Lock-free parameter automation / UI change queue applied safely right before processBlock()
struct LockFreeParamEvent {
    int paramId = 0;
    float value = 0.0f;
};

class LockFreeParamQueue {
public:
    static constexpr int kCapacity = 1024;

    LockFreeParamQueue() : fifo_(kCapacity) {}

    bool push(int paramId, float value) noexcept {
        int start1 = 0, size1 = 0, start2 = 0, size2 = 0;
        fifo_.prepareToWrite(1, start1, size1, start2, size2);
        if (size1 > 0) {
            ring_[static_cast<size_t>(start1)] = { paramId, value };
            fifo_.finishedWrite(1);
            return true;
        }
        return false;
    }

    void applyPending(juce::AudioProcessor* processor) noexcept {
        if (!processor) return;
        const int avail = fifo_.getNumReady();
        if (avail <= 0) return;
        int start1 = 0, size1 = 0, start2 = 0, size2 = 0;
        fifo_.prepareToRead(avail, start1, size1, start2, size2);
        const auto& params = processor->getParameters();
        const int numParams = params.size();
        for (int i = 0; i < size1; ++i) {
            const auto& ev = ring_[static_cast<size_t>(start1 + i)];
            if (ev.paramId >= 0 && ev.paramId < numParams) {
                if (auto* p = params.getUnchecked(ev.paramId)) {
                    p->setValue(ev.value);
                }
            }
        }
        for (int i = 0; i < size2; ++i) {
            const auto& ev = ring_[static_cast<size_t>(start2 + i)];
            if (ev.paramId >= 0 && ev.paramId < numParams) {
                if (auto* p = params.getUnchecked(ev.paramId)) {
                    p->setValue(ev.value);
                }
            }
        }
        fifo_.finishedRead(size1 + size2);
    }

private:
    juce::AbstractFifo fifo_;
    std::array<LockFreeParamEvent, kCapacity> ring_{};
};

// Dedicated low-priority background WAV writer drained from a lock-free ring buffer.
// Zero allocations, zero locks, and zero file I/O occur on the real-time audio callback.
class DiskRecorderThread final : public juce::Thread {
public:
    static constexpr int kRingCapacity = 262144; // ~5.46s stereo @ 48kHz

    DiskRecorderThread();
    ~DiskRecorderThread() override;

    bool startRecording(const juce::File& targetFile, double sampleRate, int numChannels);
    juce::File stopRecording();
    bool isRecording() const noexcept { return recording_.load(std::memory_order_acquire); }
    int64_t getRecordedSamples() const noexcept { return recordedSamples_.load(std::memory_order_relaxed); }

    // Called ONLY from the real-time audio callback (lock-free, allocation-free)
    void pushAudio(const float* left, const float* right, int numFrames) noexcept;

    void run() override;

private:
    juce::AbstractFifo fifo_;
    std::vector<float> ringL_;
    std::vector<float> ringR_;
    std::vector<float> drainL_;
    std::vector<float> drainR_;

    std::atomic<bool> recording_{ false };
    std::atomic<int64_t> recordedSamples_{ 0 };
    std::atomic<int> activeChannels_{ 2 };

    juce::File currentFile_;
    std::mutex writerMutex_;
    std::unique_ptr<juce::AudioFormatWriter> writer_;
};

struct DiagnosticLogEntry {
    int64_t timestampMs = 0;
    std::string category;
    std::string message;
};

struct HostedPluginEntry {
    int instanceId = 0;
    std::string filePath;
    std::string format;
    std::string name;
    std::string vendor;
    bool isInstrument = false;
    bool hasEditor = false;
    double preparedSampleRate = 48000.0;
    int preparedBlockSize = 128;
    std::atomic<double> preparedSampleRateAtomic{ 48000.0 };
    std::atomic<int> preparedBlockSizeAtomic{ 128 };
    std::atomic<int> negotiatedInChannels{ 2 };
    std::atomic<int> negotiatedOutChannels{ 2 };
    std::atomic<bool> needsReprepare{ false };
    std::atomic<int> latencySamples{ 0 };
    std::atomic<bool> liveEnabled{ false };
    std::atomic<bool> liveMonitor{ false };
    std::atomic<bool> retiring{ false };
    HexaPlayHead playHead;
    std::unique_ptr<juce::AudioPluginInstance> processor;
    std::unique_ptr<PluginEditorWindow> editorWindow;

    // Lock-free MIDI & Parameter queues consumed before processBlock()
    LockFreeMidiQueue rtMidiQueue;
    LockFreeParamQueue rtParamQueue;

    // Legacy MIDI queue for non-live IPC processBlock calls
    juce::MidiBuffer pendingMidi;
    std::mutex midiMutex;
    std::mutex processMutex;

    // Pre-allocated scratch buffers to avoid per-block heap allocation
    juce::AudioBuffer<float> scratchBuf;
    juce::MidiBuffer scratchMidi;
    std::vector<float> outScratchL;
    std::vector<float> outScratchR;
};

class AudioHostEngine final : public juce::AudioIODeviceCallback,
                              public juce::ChangeListener {
public:
    static constexpr int kMaxLivePlugins = 8;
    static constexpr int kMaxRtChannels = 8;
    static constexpr int kMaxRtBlockSize = 16384;

    AudioHostEngine();
    ~AudioHostEngine() override;

    void setEventEmitter(std::function<void(const nlohmann::json&)> emitter);

    bool initializeAudio(std::string& errorOut);
    void shutdown();

    // Hardware & ASIO Reset listener (kAsioResetRequest / device changes)
    void changeListenerCallback(juce::ChangeBroadcaster* source) override;

    // Real-time JUCE audio callback (no locks, no allocations, no IPC, no disk I/O)
    void audioDeviceIOCallbackWithContext(const float* const* inputChannelData,
                                          int numInputChannels,
                                          float* const* outputChannelData,
                                          int numOutputChannels,
                                          int numSamples,
                                          const juce::AudioIODeviceCallbackContext& context) override;
    void audioDeviceAboutToStart(juce::AudioIODevice* device) override;
    void audioDeviceStopped() override;

    nlohmann::json getStatus() const;
    nlohmann::json getDiagnostics() const;
    nlohmann::json scanPlugins(const std::vector<std::string>& customFolders);
    nlohmann::json loadPlugin(const std::string& filePath,
                              const std::string& formatHint,
                              double sampleRate,
                              int blockSize,
                              const std::string& initialStateBase64 = "");
    nlohmann::json unloadPlugin(int instanceId);
    nlohmann::json getParams(int instanceId);
    nlohmann::json setParam(int instanceId, int paramId, double normalizedValue);
    nlohmann::json sendMidi(int instanceId, const nlohmann::json& eventsJson);
    nlohmann::json processBlock(int instanceId,
                                int numFrames,
                                const std::vector<float>& inL,
                                const std::vector<float>& inR,
                                const nlohmann::json& midiJson,
                                double samplePos,
                                double bpm,
                                bool isPlaying,
                                bool binaryAudio = false);
    nlohmann::json openEditor(int instanceId, const std::string& parentHwndHex = "");
    nlohmann::json closeEditor(int instanceId);
    nlohmann::json getState(int instanceId);
    nlohmann::json setState(int instanceId, const std::string& stateBase64);
    nlohmann::json listAudioDevices();
    nlohmann::json listMidiDevices();
    nlohmann::json setAudioDevice(const nlohmann::json& opts);
    nlohmann::json openAudioControlPanel();

    // Native real-time live monitoring, tracking VST slots & lock-free disk recording
    nlohmann::json setLiveTrack(int instanceId, bool enabled, bool monitor);
    nlohmann::json setNativeMonitor(bool enabled);
    nlohmann::json startNativeRecording(const std::string& filePath);
    nlohmann::json stopNativeRecording();
    nlohmann::json getNativeMeters() const;

    bool runSelfTest(std::string& summaryOut);

private:
    std::shared_ptr<HostedPluginEntry> findEntry(int instanceId) const;
    nlohmann::json serializePluginParams(juce::AudioProcessor* processor) const;
    std::vector<juce::File> collectPluginFiles(const std::vector<std::string>& extraDirs) const;
    int getTotalLivePdcSamples() const noexcept;
    void ensurePreferredDriverType();
    bool negotiatePluginBusLayout(juce::AudioPluginInstance* proc, int& outInCh, int& outOutCh);
    void reprepareAllPlugins(double newSr, int newBs, const char* reason);
    void appendDiagnostic(const std::string& category, const std::string& message);
    void emitEvent(const nlohmann::json& payload);

    juce::AudioPluginFormatManager formatManager_;
    juce::AudioDeviceManager deviceManager_;
    DiskRecorderThread diskRecorder_;

    // Lock-free active live plugin slots read by the real-time audio callback
    std::array<std::atomic<HostedPluginEntry*>, kMaxLivePlugins> liveTrackSlots_{};
    juce::AudioBuffer<float> rtAudioBuffer_;
    juce::MidiBuffer rtMidiBuffer_;
    std::atomic<bool> nativeMonitorEnabled_{ false };
    std::atomic<bool> callbackAttached_{ false };
    std::atomic<bool> changeListenerAttached_{ false };
    std::atomic<bool> suppressChangeCallback_{ false };
    std::atomic<bool> reprepareScheduled_{ false };
    std::shared_ptr<std::atomic<bool>> aliveFlag_ = std::make_shared<std::atomic<bool>>(true);
    std::atomic<double> rtSampleRate_{ 48000.0 };
    std::atomic<int> rtBlockSize_{ 128 };
    std::atomic<int> rtInputLatency_{ 0 };
    std::atomic<int> rtOutputLatency_{ 0 };
    std::atomic<int> rtNumInChannels_{ 2 };
    std::atomic<int> rtNumOutChannels_{ 2 };
    std::atomic<float> rtPeakInL_{ 0.0f };
    std::atomic<float> rtPeakInR_{ 0.0f };
    std::atomic<float> rtPeakOutL_{ 0.0f };
    std::atomic<float> rtPeakOutR_{ 0.0f };

    std::map<int, std::shared_ptr<HostedPluginEntry>> instances_;
    int nextInstanceId_ = 1;
    bool audioInitialized_ = false;
    double sampleRate_ = 48000.0;
    int blockSize_ = 128;
    double requestedSampleRate_ = 48000.0;
    int requestedBufferSize_ = 128;

    mutable std::mutex engineMutex_;
    mutable std::mutex diagMutex_;
    std::deque<DiagnosticLogEntry> diagnostics_;
    std::function<void(const nlohmann::json&)> eventEmitter_;
};

} // namespace hexa
