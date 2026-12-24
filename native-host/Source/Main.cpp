#include "AudioHostEngine.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#if defined(_WIN32)
  #ifndef NOMINMAX
    #define NOMINMAX
  #endif
  #include <windows.h>
#else
  #include <unistd.h>
#endif

namespace {

// Low-level pipe writer that works reliably in Windows /SUBSYSTEM:WINDOWS GUI apps
// where MSVC std::cout may be unbound or buffered unexpectedly.
bool writeAllToStdoutPipe(const std::string& data) {
    if (data.empty()) return true;
#if defined(_WIN32)
    HANDLE hOut = GetStdHandle(STD_OUTPUT_HANDLE);
    if (hOut == nullptr || hOut == INVALID_HANDLE_VALUE) return false;
    const char* ptr = data.data();
    size_t remaining = data.size();
    while (remaining > 0) {
        DWORD toWrite = static_cast<DWORD>(remaining > 65536 ? 65536 : remaining);
        DWORD written = 0;
        if (!WriteFile(hOut, ptr, toWrite, &written, nullptr) || written == 0) {
            return false;
        }
        ptr += written;
        remaining -= written;
    }
    return true;
#else
    const char* ptr = data.data();
    size_t remaining = data.size();
    while (remaining > 0) {
        ssize_t written = ::write(STDOUT_FILENO, ptr, remaining);
        if (written <= 0) return false;
        ptr += written;
        remaining -= static_cast<size_t>(written);
    }
    return true;
#endif
}

bool readChunkFromStdinPipe(char* buffer, size_t maxBytes, size_t& outBytes) {
    outBytes = 0;
#if defined(_WIN32)
    HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
    if (hIn == nullptr || hIn == INVALID_HANDLE_VALUE) return false;
    DWORD bytesRead = 0;
    if (!ReadFile(hIn, buffer, static_cast<DWORD>(maxBytes), &bytesRead, nullptr)) {
        return false;
    }
    outBytes = static_cast<size_t>(bytesRead);
    return bytesRead > 0;
#else
    ssize_t n = ::read(STDIN_FILENO, buffer, maxBytes);
    if (n <= 0) return false;
    outBytes = static_cast<size_t>(n);
    return true;
#endif
}

bool hasValidStdinPipe() {
#if defined(_WIN32)
    HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
    return hIn != nullptr && hIn != INVALID_HANDLE_VALUE;
#else
    return true;
#endif
}

} // namespace

class HexaNativeHostApp final : public juce::JUCEApplication {
public:
    const juce::String getApplicationName() override { return "Hexa Native Host"; }
    const juce::String getApplicationVersion() override { return "0.2.0"; }
    bool moreThanOneInstanceAllowed() override { return true; }

    void initialise(const juce::String& commandLine) override {
#if defined(_WIN32)
        SetPriorityClass(GetCurrentProcess(), HIGH_PRIORITY_CLASS);
        if (auto* user32 = GetModuleHandleW(L"user32.dll")) {
            using SetDpiCtxFn = BOOL(WINAPI*)(HANDLE);
            if (auto fn = reinterpret_cast<SetDpiCtxFn>(GetProcAddress(user32, "SetProcessDpiAwarenessContext"))) {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 == ((HANDLE)-4)
                fn(reinterpret_cast<HANDLE>(static_cast<intptr_t>(-4)));
            } else {
                SetProcessDPIAware();
            }
        }
#endif
        engine_ = std::make_unique<hexa::AudioHostEngine>();
        engine_->setEventEmitter([this](const nlohmann::json& payload) {
            sendJson(payload);
        });

        if (commandLine.contains("--self-test")) {
            std::string summary;
            const bool ok = engine_->runSelfTest(summary);
            writeAllToStdoutPipe(summary + "\n");
            setApplicationReturnValue(ok ? 0 : 1);
            quit();
            return;
        }

        // Start IPC loop immediately so Electron never waits on slow audio drivers
        running_.store(true);
        sendJson({
            { "event", "ready" },
            { "backend", "juce" },
            { "juceVersion", "8.0.4" },
            { "stdinValid", hasValidStdinPipe() }
        });

        ipcThread_ = std::thread([this]() { runStdinLoop(); });

        // Initialize audio hardware asynchronously after ready handshake
        juce::MessageManager::callAsync([this]() {
            if (!running_.load() || !engine_) return;
            std::string audioErr;
            engine_->initializeAudio(audioErr);
        });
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
        writeAllToStdoutPipe(msg.dump() + "\n");
    }

    void runStdinLoop() {
#if defined(_WIN32)
        SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
#endif
        if (!hasValidStdinPipe()) {
            // Stay alive rather than silently exiting when launched without stdin handle
            return;
        }

        std::string pending;
        char chunk[65536];
        size_t n = 0;

        while (running_.load() && readChunkFromStdinPipe(chunk, sizeof(chunk), n)) {
            pending.append(chunk, n);

            size_t newlinePos = std::string::npos;
            while ((newlinePos = pending.find('\n')) != std::string::npos) {
                std::string line = pending.substr(0, newlinePos);
                pending.erase(0, newlinePos + 1);
                if (!line.empty() && line.back() == '\r') {
                    line.pop_back();
                }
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
                    return;
                }

                // Commands that mutate AudioProcessorGraph, COM/ASIO devices, or native HWNDs MUST run on JUCE Message Thread
                const bool needsMessageThread =
                    (cmd == "load" || cmd == "unload" || cmd == "open_editor" || cmd == "close_editor" ||
                     cmd == "scan" || cmd == "list_audio_devices" || cmd == "set_audio_device" ||
                     cmd == "open_audio_control_panel" || cmd == "get_state" || cmd == "set_state" ||
                     cmd == "set_live_track" || cmd == "start_native_recording" || cmd == "stop_native_recording");

                if (needsMessageThread) {
                    juce::MessageManager::callAsync([this, reqId, cmd, req]() {
                        if (!running_.load()) return;
                        nlohmann::json resp = handleCommand(cmd, req);
                        if (!running_.load()) return;
                        resp["id"] = reqId;
                        sendJson(resp);
                    });
                } else {
                    nlohmann::json resp = handleCommand(cmd, req);
                    resp["id"] = reqId;
                    sendJson(resp);
                }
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
            if (cmd == "get_diagnostics") {
                return engine_->getDiagnostics();
            }
            if (cmd == "load") {
                return engine_->loadPlugin(
                    req.value("path", ""),
                    req.value("format", "AUTO"),
                    req.value("sampleRate", 48000.0),
                    req.value("blockSize", 128),
                    req.value("initialStateBase64", ""));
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
                auto decodeFloatB64 = [](const std::string& b64, std::vector<float>& dst) {
                    if (b64.empty()) return;
                    juce::MemoryOutputStream mos;
                    if (juce::Base64::convertFromBase64(mos, juce::String::fromUTF8(b64.c_str()))) {
                        const size_t count = mos.getDataSize() / sizeof(float);
                        dst.resize(count);
                        if (count > 0) {
                            std::memcpy(dst.data(), mos.getData(), count * sizeof(float));
                        }
                    }
                };
                if (req.contains("leftB64") && req["leftB64"].is_string()) {
                    decodeFloatB64(req["leftB64"].get<std::string>(), inL);
                } else if (req.contains("left") && req["left"].is_array()) {
                    inL = req["left"].get<std::vector<float>>();
                }
                if (req.contains("rightB64") && req["rightB64"].is_string()) {
                    decodeFloatB64(req["rightB64"].get<std::string>(), inR);
                } else if (req.contains("right") && req["right"].is_array()) {
                    inR = req["right"].get<std::vector<float>>();
                }
                return engine_->processBlock(
                    req.value("instanceId", 0),
                    req.value("numFrames", 512),
                    inL,
                    inR,
                    req.value("midi", nlohmann::json::array()),
                    req.value("samplePos", 0.0),
                    req.value("bpm", 120.0),
                    req.value("isPlaying", false),
                    req.value("binaryAudio", false));
            }
            if (cmd == "open_editor") {
                return engine_->openEditor(
                    req.value("instanceId", 0),
                    req.value("parentHwnd", ""));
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
            if (cmd == "list_midi_devices") {
                return engine_->listMidiDevices();
            }
            if (cmd == "set_audio_device") {
                return engine_->setAudioDevice(req);
            }
            if (cmd == "open_audio_control_panel") {
                return engine_->openAudioControlPanel();
            }
            if (cmd == "set_live_track") {
                return engine_->setLiveTrack(
                    req.value("instanceId", 0),
                    req.value("enabled", false),
                    req.value("monitor", false));
            }
            if (cmd == "set_native_monitor") {
                return engine_->setNativeMonitor(req.value("enabled", false));
            }
            if (cmd == "start_native_recording") {
                return engine_->startNativeRecording(req.value("filePath", ""));
            }
            if (cmd == "stop_native_recording") {
                return engine_->stopNativeRecording();
            }
            if (cmd == "get_native_meters") {
                return engine_->getNativeMeters();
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
