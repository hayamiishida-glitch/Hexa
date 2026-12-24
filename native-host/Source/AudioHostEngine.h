#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <nlohmann/json.hpp>

#include <atomic>
#include <cmath>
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
                       std::function<void()> onClosed);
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

struct HostedPluginEntry {
    int instanceId = 0;
    std::string filePath;
    std::string format;
    std::string name;
    std::string vendor;
    bool isInstrument = false;
    bool hasEditor = false;
    double preparedSampleRate = 48000.0;
    int preparedBlockSize = 1024;
    HexaPlayHead playHead;
    std::unique_ptr<juce::AudioPluginInstance> processor;
    std::unique_ptr<PluginEditorWindow> editorWindow;
    juce::MidiBuffer pendingMidi;
    std::mutex midiMutex;
    std::mutex processMutex;
};

class AudioHostEngine {
public:
    AudioHostEngine();
    ~AudioHostEngine();

    bool initializeAudio(std::string& errorOut);
    void shutdown();

    nlohmann::json getStatus() const;
    nlohmann::json scanPlugins(const std::vector<std::string>& customFolders);
    nlohmann::json loadPlugin(const std::string& filePath,
                              const std::string& formatHint,
                              double sampleRate,
                              int blockSize);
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
    nlohmann::json openEditor(int instanceId);
    nlohmann::json closeEditor(int instanceId);
    nlohmann::json getState(int instanceId);
    nlohmann::json setState(int instanceId, const std::string& stateBase64);
    nlohmann::json listAudioDevices();
    nlohmann::json listMidiDevices();
    nlohmann::json setAudioDevice(const nlohmann::json& opts);
    nlohmann::json openAudioControlPanel();

    bool runSelfTest(std::string& summaryOut);

private:
    std::shared_ptr<HostedPluginEntry> findEntry(int instanceId) const;
    nlohmann::json serializePluginParams(juce::AudioProcessor* processor) const;
    std::vector<juce::File> collectPluginFiles(const std::vector<std::string>& extraDirs) const;

    juce::AudioPluginFormatManager formatManager_;
    juce::AudioDeviceManager deviceManager_;

    std::map<int, std::shared_ptr<HostedPluginEntry>> instances_;
    int nextInstanceId_ = 1;
    bool audioInitialized_ = false;
    double sampleRate_ = 48000.0;
    int blockSize_ = 512;

    mutable std::mutex engineMutex_;
};

} // namespace hexa
