#include "AudioHostEngine.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <cstdio>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

class HexaNativeHostApp final : public juce::JUCEApplication {
public:
    const juce::String getApplicationName() override { return "Hexa Native Host"; }
    const juce::String getApplicationVersion() override { return "0.2.0"; }
    bool moreThanOneInstanceAllowed() override { return true; }

    void initialise(const juce::String& commandLine) override {
        engine_ = std::make_unique<hexa::AudioHostEngine>();

        if (commandLine.contains("--self-test")) {
            std::string summary;
            const bool ok = engine_->runSelfTest(summary);
            std::cout << summary << std::endl;
            std::fflush(stdout);
            setApplicationReturnValue(ok ? 0 : 1);
            quit();
            return;
        }

        std::string audioErr;
        engine_->initializeAudio(audioErr);
        if (!audioErr.empty()) {
            std::cerr << "[HexaNativeHost] Audio init warning: " << audioErr << std::endl;
        }

        running_.store(true);
        ipcThread_ = std::thread([this]() { runStdinLoop(); });
    }

    void shutdown() override {
        running_.store(false);
        if (ipcThread_.joinable()) {
            ipcThread_.detach();
        }
        if (engine_) {
            engine_->shutdown();
            engine_.reset();
        }
    }

    void systemRequestedQuit() override {
        quit();
    }

private:
    void sendJson(const nlohmann::json& msg) {
        std::lock_guard<std::mutex> lock(stdoutMutex_);
        std::cout << msg.dump() << "\n";
        std::cout.flush();
    }

    void runStdinLoop() {
        std::string line;
        while (running_.load() && std::getline(std::cin, line)) {
            if (line.empty()) continue;

            nlohmann::json req;
            try {
                req = nlohmann::json::parse(line);
            } catch (const std::exception& e) {
                sendJson({ { "ok", false }, { "error", std::string("Invalid JSON: ") + e.what() } });
                continue;
            }

            const int reqId = req.value("id", 0);
            const std::string cmd = req.value("cmd", "");

            if (cmd == "shutdown") {
                sendJson({ { "id", reqId }, { "ok", true } });
                juce::MessageManager::callAsync([this]() { quit(); });
                break;
            }

            // Commands that mutate AudioProcessorGraph or open native HWNDs MUST run on JUCE Message Thread
            const bool needsMessageThread =
                (cmd == "load" || cmd == "unload" || cmd == "open_editor" || cmd == "close_editor" ||
                 cmd == "scan" || cmd == "set_audio_device" || cmd == "get_state" || cmd == "set_state");

            if (needsMessageThread) {
                juce::MessageManager::callAsync([this, reqId, cmd, req]() {
                    nlohmann::json resp = handleCommand(cmd, req);
                    resp["id"] = reqId;
                    sendJson(resp);
                });
            } else {
                nlohmann::json resp = handleCommand(cmd, req);
                resp["id"] = reqId;
                sendJson(resp);
            }
        }

        if (running_.load()) {
            juce::MessageManager::callAsync([this]() { quit(); });
        }
    }

    nlohmann::json handleCommand(const std::string& cmd, const nlohmann::json& req) {
        if (!engine_) {
            return { { "ok", false }, { "error", "Engine shutting down" } };
        }
        try {
            if (cmd == "ping" || cmd == "status") {
                return engine_->getStatus();
            }
            if (cmd == "scan") {
                std::vector<std::string> dirs;
                if (req.contains("folders") && req["folders"].is_array()) {
                    for (const auto& d : req["folders"]) {
                        if (d.is_string()) dirs.push_back(d.get<std::string>());
                    }
                }
                return engine_->scanPlugins(dirs);
            }
            if (cmd == "load") {
                return engine_->loadPlugin(
                    req.value("path", ""),
                    req.value("format", "AUTO"),
                    req.value("sampleRate", 48000.0),
                    req.value("blockSize", 512));
            }
            if (cmd == "unload") {
                return engine_->unloadPlugin(req.value("instanceId", 0));
            }
            if (cmd == "get_params") {
                return engine_->getParams(req.value("instanceId", 0));
            }
            if (cmd == "set_param") {
                return engine_->setParam(
                    req.value("instanceId", 0),
                    req.value("paramId", 0),
                    req.value("value", 0.0));
            }
            if (cmd == "send_midi") {
                return engine_->sendMidi(
                    req.value("instanceId", 0),
                    req.value("events", nlohmann::json::array()));
            }
            if (cmd == "process_audio") {
                std::vector<float> inL, inR;
                if (req.contains("left") && req["left"].is_array()) inL = req["left"].get<std::vector<float>>();
                if (req.contains("right") && req["right"].is_array()) inR = req["right"].get<std::vector<float>>();
                return engine_->processBlock(
                    req.value("instanceId", 0),
                    req.value("numFrames", 512),
                    inL,
                    inR,
                    req.value("midi", nlohmann::json::array()),
                    req.value("samplePos", 0.0),
                    req.value("bpm", 120.0),
                    req.value("isPlaying", false));
            }
            if (cmd == "open_editor") {
                return engine_->openEditor(req.value("instanceId", 0));
            }
            if (cmd == "close_editor") {
                return engine_->closeEditor(req.value("instanceId", 0));
            }
            if (cmd == "get_state") {
                return engine_->getState(req.value("instanceId", 0));
            }
            if (cmd == "set_state") {
                return engine_->setState(
                    req.value("instanceId", 0),
                    req.value("stateBase64", ""));
            }
            if (cmd == "list_audio_devices") {
                return engine_->listAudioDevices();
            }
            if (cmd == "set_audio_device") {
                return engine_->setAudioDevice(req);
            }
            return { { "ok", false }, { "error", "Unknown command: " + cmd } };
        } catch (const std::exception& e) {
            return { { "ok", false }, { "error", e.what() } };
        }
    }

    std::unique_ptr<hexa::AudioHostEngine> engine_;
    std::atomic<bool> running_{false};
    std::thread ipcThread_;
    std::mutex stdoutMutex_;
};

START_JUCE_APPLICATION(HexaNativeHostApp)
