#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <nlohmann/json.hpp>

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

struct HostedPluginEntry {
    int instanceId = 0;
    std::string filePath;
    std::string format;
    std::string name;
    std::string vendor;
    bool isInstrument = false;
    bool hasEditor = false;
    juce::AudioProcessorGraph::Node::Ptr graphNode;
    std::unique_ptr<PluginEditorWindow> editorWindow;
    juce::MidiBuffer pendingMidi;
    std::mutex midiMutex;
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
                                bool isPlaying);
    nlohmann::json openEditor(int instanceId);
    nlohmann::json closeEditor(int instanceId);
    nlohmann::json getState(int instanceId);
    nlohmann::json setState(int instanceId, const std::string& stateBase64);
    nlohmann::json listAudioDevices();
    nlohmann::json setAudioDevice(const nlohmann::json& opts);

    bool runSelfTest(std::string& summaryOut);

private:
    void rebuildGraphConnections();
    nlohmann::json serializePluginParams(juce::AudioProcessor* processor) const;
    std::vector<juce::File> collectPluginFiles(const std::vector<std::string>& extraDirs) const;

    juce::AudioPluginFormatManager formatManager_;
    juce::AudioDeviceManager deviceManager_;
    juce::AudioProcessorPlayer graphPlayer_;
    juce::AudioProcessorGraph graph_;

    juce::AudioProcessorGraph::Node::Ptr audioInNode_;
    juce::AudioProcessorGraph::Node::Ptr audioOutNode_;
    juce::AudioProcessorGraph::Node::Ptr midiInNode_;

    std::map<int, std::unique_ptr<HostedPluginEntry>> instances_;
    int nextInstanceId_ = 1;
    bool audioInitialized_ = false;
    double sampleRate_ = 48000.0;
    int blockSize_ = 512;

    mutable std::mutex engineMutex_;
};

} // namespace hexa
