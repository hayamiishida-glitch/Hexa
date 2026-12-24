#include "vst_abi.hpp"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#if defined(_WIN32)
  #ifndef NOMINMAX
    #define NOMINMAX
  #endif
  #include <fcntl.h>
  #include <io.h>
  #include <objbase.h>
  #include <windows.h>
#else
  #include <dlfcn.h>
  #include <unistd.h>
  #if defined(__APPLE__)
    #include <AudioToolbox/AudioToolbox.h>
    #include <AudioUnit/AudioUnit.h>
    #include <CoreFoundation/CoreFoundation.h>
  #endif
#endif

#if defined(__SSE__) || defined(_M_X64) || (defined(_M_IX86_FP) && _M_IX86_FP >= 1)
  #include <xmmintrin.h>
  #define HEXA_HAS_SSE_MXCSR 1
#endif

namespace fs = std::filesystem;

namespace hexa_vst {

struct ScopedDenormalGuard {
#if defined(HEXA_HAS_SSE_MXCSR)
  unsigned int prevMxcsr = 0;
  ScopedDenormalGuard() noexcept {
    prevMxcsr = _mm_getcsr();
    // Flush-to-Zero (bit 15 = 0x8000) + Denormals-Are-Zero (bit 6 = 0x0040)
    _mm_setcsr(prevMxcsr | 0x8040u);
  }
  ~ScopedDenormalGuard() noexcept {
    _mm_setcsr(prevMxcsr);
  }
#else
  ScopedDenormalGuard() noexcept = default;
#endif
};

static inline float sanitizeSample(float s) noexcept {
  if (!std::isfinite(s) || std::fabs(s) < 1e-18f) return 0.0f;
  return std::clamp(s, -4.0f, 4.0f);
}

static inline int32_t countSpeakerBits(uint64_t arr) noexcept {
  int32_t count = 0;
  while (arr != 0ULL) {
    count += static_cast<int32_t>(arr & 1ULL);
    arr >>= 1ULL;
  }
  return count;
}

// ============================================================================
// Binary Wire Protocol
// ============================================================================
constexpr uint32_t kWireMagic = 0x41584548u; // 'HEXA'
constexpr uint32_t kMaxPayloadBytes = 64u * 1024u * 1024u;

enum MsgType : uint16_t {
  kMsgPing         = 1,
  kMsgLoadPlugin   = 2,
  kMsgUnloadPlugin = 3,
  kMsgProcessAudio = 4,
  kMsgSendMidi     = 5,
  kMsgSetParam     = 6,
  kMsgGetParams    = 7,
  kMsgOpenEditor   = 8,
  kMsgCloseEditor  = 9,
  kMsgGetState     = 10,
  kMsgSetState     = 11,
  kMsgShutdown     = 12,
};

#pragma pack(push, 1)
struct PacketHeader {
  uint32_t magic;
  uint16_t msgType;
  uint16_t flags;
  uint32_t reqId;
  uint32_t instanceId;
  uint32_t payloadLen;
};
#pragma pack(pop)

static_assert(sizeof(PacketHeader) == 20, "PacketHeader must be 20 bytes");
static_assert(sizeof(VstMidiEvent) >= 32, "VstMidiEvent ABI mismatch");

struct MidiEventItem {
  uint32_t deltaFrames = 0;
  uint8_t status = 0;
  uint8_t data1 = 0;
  uint8_t data2 = 0;
  uint8_t flags = 0;
};

struct ParamDescriptor {
  uint32_t id = 0;
  std::string name;
  std::string label;
  double value = 0.0;
  double defaultValue = 0.0;
  int32_t stepCount = 0;
};

// ============================================================================
// Lightweight JSON Helpers & Base64
// ============================================================================
static std::string jsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (unsigned char c : s) {
    switch (c) {
      case '"':  out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(c));
          out += buf;
        } else {
          out += static_cast<char>(c);
        }
    }
  }
  return out;
}

static std::string extractJsonString(const std::string& json, const std::string& key, const std::string& fallback = "") {
  const std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return fallback;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return fallback;
  pos++;
  while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t' || json[pos] == '\n' || json[pos] == '\r')) pos++;
  if (pos >= json.size() || json[pos] != '"') return fallback;
  pos++;
  std::string res;
  while (pos < json.size()) {
    char c = json[pos++];
    if (c == '"') return res;
    if (c == '\\' && pos < json.size()) {
      char esc = json[pos++];
      switch (esc) {
        case '"': res.push_back('"'); break;
        case '\\': res.push_back('\\'); break;
        case '/': res.push_back('/'); break;
        case 'b': res.push_back('\b'); break;
        case 'f': res.push_back('\f'); break;
        case 'n': res.push_back('\n'); break;
        case 'r': res.push_back('\r'); break;
        case 't': res.push_back('\t'); break;
        default: res.push_back(esc); break;
      }
    } else {
      res.push_back(c);
    }
  }
  return fallback;
}

static double extractJsonNumber(const std::string& json, const std::string& key, double fallback = 0.0) {
  const std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return fallback;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return fallback;
  pos++;
  while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t' || json[pos] == '\n' || json[pos] == '\r')) pos++;
  if (pos >= json.size()) return fallback;
  char* endPtr = nullptr;
  double val = std::strtod(json.c_str() + pos, &endPtr);
  if (endPtr == json.c_str() + pos) return fallback;
  return val;
}

static std::vector<MidiEventItem> extractMidiEvents(const std::string& json) {
  std::vector<MidiEventItem> events;
  size_t pos = 0;
  while ((pos = json.find('{', pos)) != std::string::npos) {
    size_t end = json.find('}', pos);
    if (end == std::string::npos) break;
    std::string obj = json.substr(pos, end - pos + 1);
    if (obj.find("\"status\"") != std::string::npos) {
      MidiEventItem item;
      item.deltaFrames = static_cast<uint32_t>(std::max(0.0, extractJsonNumber(obj, "deltaFrames", 0.0)));
      item.status = static_cast<uint8_t>(std::clamp(static_cast<int>(extractJsonNumber(obj, "status", 0.0)), 0, 255));
      item.data1 = static_cast<uint8_t>(std::clamp(static_cast<int>(extractJsonNumber(obj, "data1", 0.0)), 0, 127));
      item.data2 = static_cast<uint8_t>(std::clamp(static_cast<int>(extractJsonNumber(obj, "data2", 0.0)), 0, 127));
      events.push_back(item);
    }
    pos = end + 1;
  }
  return events;
}

static std::string base64Encode(const uint8_t* data, size_t len) {
  static constexpr char kTable[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((len + 2) / 3) * 4);
  for (size_t i = 0; i < len; i += 3) {
    uint32_t b = static_cast<uint32_t>(data[i]) << 16;
    if (i + 1 < len) b |= static_cast<uint32_t>(data[i + 1]) << 8;
    if (i + 2 < len) b |= static_cast<uint32_t>(data[i + 2]);
    out.push_back(kTable[(b >> 18) & 0x3F]);
    out.push_back(kTable[(b >> 12) & 0x3F]);
    out.push_back((i + 1 < len) ? kTable[(b >> 6) & 0x3F] : '=');
    out.push_back((i + 2 < len) ? kTable[b & 0x3F] : '=');
  }
  return out;
}

static std::vector<uint8_t> base64Decode(const std::string& input) {
  static int8_t kDec[256];
  static bool initialized = false;
  if (!initialized) {
    std::memset(kDec, -1, sizeof(kDec));
    const char* alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (int i = 0; i < 64; ++i) kDec[static_cast<uint8_t>(alpha[i])] = static_cast<int8_t>(i);
    initialized = true;
  }
  std::vector<uint8_t> out;
  out.reserve((input.size() * 3) / 4);
  uint32_t val = 0;
  int valb = -8;
  for (unsigned char c : input) {
    if (kDec[c] == -1) {
      if (c == '=') break;
      continue;
    }
    val = (val << 6) + kDec[c];
    valb += 6;
    if (valb >= 0) {
      out.push_back(static_cast<uint8_t>((val >> valb) & 0xFF));
      valb -= 8;
    }
  }
  return out;
}

static std::string utf16ToUtf8(const char16_t* s, size_t maxChars = 128) {
  std::string out;
  for (size_t i = 0; i < maxChars && s[i] != 0; ++i) {
    uint16_t ch = static_cast<uint16_t>(s[i]);
    if (ch < 0x80) {
      out.push_back(static_cast<char>(ch));
    } else if (ch < 0x800) {
      out.push_back(static_cast<char>(0xC0 | (ch >> 6)));
      out.push_back(static_cast<char>(0x80 | (ch & 0x3F)));
    } else {
      out.push_back(static_cast<char>(0xE0 | (ch >> 12)));
      out.push_back(static_cast<char>(0x80 | ((ch >> 6) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | (ch & 0x3F)));
    }
  }
  return out;
}

static void asciiToUtf16(const char* src, char16_t* dst, size_t dstChars) {
  size_t i = 0;
  while (i + 1 < dstChars && src[i] != '\0') {
    dst[i] = static_cast<char16_t>(static_cast<uint8_t>(src[i]));
    ++i;
  }
  if (dstChars > 0) dst[i] = 0;
}

// ============================================================================
// Dynamic Library Wrapper
// ============================================================================
class DynamicLib {
public:
  DynamicLib() = default;
  ~DynamicLib() { unload(); }
  DynamicLib(const DynamicLib&) = delete;
  DynamicLib& operator=(const DynamicLib&) = delete;

  bool load(const std::string& path, std::string& errOut) {
    unload();
#if defined(_WIN32)
    std::wstring widePath;
    int len = MultiByteToWideChar(CP_UTF8, 0, path.c_str(), -1, nullptr, 0);
    if (len > 0) {
      widePath.resize(static_cast<size_t>(len));
      MultiByteToWideChar(CP_UTF8, 0, path.c_str(), -1, widePath.data(), len);
    }
    handle_ = LoadLibraryExW(widePath.c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
    if (!handle_) {
      handle_ = LoadLibraryW(widePath.c_str());
    }
    if (!handle_) {
      errOut = "Windows LoadLibrary failed (error " + std::to_string(GetLastError()) + ")";
      return false;
    }
    return true;
#else
    handle_ = dlopen(path.c_str(), RTLD_LAZY | RTLD_LOCAL);
    if (!handle_) {
      const char* e = dlerror();
      errOut = e ? std::string(e) : "dlopen failed";
      return false;
    }
    return true;
#endif
  }

  void* getSymbol(const char* name) const {
    if (!handle_) return nullptr;
#if defined(_WIN32)
    return reinterpret_cast<void*>(GetProcAddress(handle_, name));
#else
    return dlsym(handle_, name);
#endif
  }

  void unload() {
    if (!handle_) return;
#if defined(_WIN32)
    FreeLibrary(handle_);
#else
    dlclose(handle_);
#endif
    handle_ = nullptr;
  }

private:
#if defined(_WIN32)
  HMODULE handle_ = nullptr;
#else
  void* handle_ = nullptr;
#endif
};

// ============================================================================
// VST3 Host COM Implementations (IBStream, IHostApplication, IParameterChanges, IEventList, IPlugFrame)
// ============================================================================
class MemoryBStream final : public IBStream {
public:
  MemoryBStream() = default;
  explicit MemoryBStream(std::vector<uint8_t> initial) : data_(std::move(initial)) {}
  virtual ~MemoryBStream() = default;

  tresult VST3_CALL queryInterface(const TUID _iid, void** obj) override {
    if (uidEqual(_iid, kIID_FUnknown) || uidEqual(_iid, kIID_IBStream)) {
      addRef();
      *obj = static_cast<IBStream*>(this);
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 VST3_CALL addRef() override { return ++refCount_; }
  uint32 VST3_CALL release() override {
    uint32 r = --refCount_;
    if (r == 0) delete this;
    return r;
  }

  tresult VST3_CALL read(void* buffer, int32 numBytes, int32* numBytesRead) override {
    if (!buffer || numBytes < 0) return kResultFalse;
    size_t avail = (pos_ < data_.size()) ? (data_.size() - pos_) : 0;
    size_t toRead = std::min(avail, static_cast<size_t>(numBytes));
    if (toRead > 0) {
      std::memcpy(buffer, data_.data() + pos_, toRead);
      pos_ += toRead;
    }
    if (numBytesRead) *numBytesRead = static_cast<int32>(toRead);
    return kResultOk;
  }

  tresult VST3_CALL write(void* buffer, int32 numBytes, int32* numBytesWritten) override {
    if (!buffer || numBytes < 0) return kResultFalse;
    size_t endPos = pos_ + static_cast<size_t>(numBytes);
    if (endPos > data_.size()) data_.resize(endPos);
    if (numBytes > 0) {
      std::memcpy(data_.data() + pos_, buffer, static_cast<size_t>(numBytes));
      pos_ = endPos;
    }
    if (numBytesWritten) *numBytesWritten = numBytes;
    return kResultOk;
  }

  tresult VST3_CALL seek(int64 pos, int32 mode, int64* result) override {
    int64 target = 0;
    if (mode == 0) target = pos; // kIBSeekSet
    else if (mode == 1) target = static_cast<int64>(pos_) + pos; // kIBSeekCur
    else if (mode == 2) target = static_cast<int64>(data_.size()) + pos; // kIBSeekEnd
    if (target < 0) target = 0;
    pos_ = static_cast<size_t>(target);
    if (result) *result = static_cast<int64>(pos_);
    return kResultOk;
  }

  tresult VST3_CALL tell(int64* pos) override {
    if (pos) *pos = static_cast<int64>(pos_);
    return kResultOk;
  }

  const std::vector<uint8_t>& bytes() const { return data_; }

private:
  std::atomic<uint32> refCount_{1};
  std::vector<uint8_t> data_;
  size_t pos_ = 0;
};

class HostParamValueQueue final : public IParamValueQueue {
public:
  explicit HostParamValueQueue(ParamID id = 0) : paramId_(id) {}

  tresult VST3_CALL queryInterface(const TUID _iid, void** obj) override {
    if (uidEqual(_iid, kIID_FUnknown) || uidEqual(_iid, kIID_IParamValueQueue)) {
      addRef();
      *obj = static_cast<IParamValueQueue*>(this);
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 VST3_CALL addRef() override { return ++refCount_; }
  uint32 VST3_CALL release() override { return --refCount_; }

  ParamID VST3_CALL getParameterId() override { return paramId_; }
  int32 VST3_CALL getPointCount() override { return static_cast<int32>(points_.size()); }
  tresult VST3_CALL getPoint(int32 index, int32& sampleOffset, ParamValue& value) override {
    if (index < 0 || static_cast<size_t>(index) >= points_.size()) return kResultFalse;
    sampleOffset = points_[static_cast<size_t>(index)].first;
    value = points_[static_cast<size_t>(index)].second;
    return kResultOk;
  }
  tresult VST3_CALL addPoint(int32 sampleOffset, ParamValue value, int32& index) override {
    index = static_cast<int32>(points_.size());
    points_.emplace_back(sampleOffset, value);
    return kResultOk;
  }

  void reset(ParamID id) {
    paramId_ = id;
    points_.clear();
  }

private:
  std::atomic<uint32> refCount_{1};
  ParamID paramId_ = 0;
  std::vector<std::pair<int32, ParamValue>> points_;
};

class HostParameterChanges final : public IParameterChanges {
public:
  tresult VST3_CALL queryInterface(const TUID _iid, void** obj) override {
    if (uidEqual(_iid, kIID_FUnknown) || uidEqual(_iid, kIID_IParameterChanges)) {
      addRef();
      *obj = static_cast<IParameterChanges*>(this);
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 VST3_CALL addRef() override { return ++refCount_; }
  uint32 VST3_CALL release() override { return --refCount_; }

  int32 VST3_CALL getParameterCount() override { return static_cast<int32>(usedCount_); }
  IParamValueQueue* VST3_CALL getParameterData(int32 index) override {
    if (index < 0 || static_cast<size_t>(index) >= usedCount_) return nullptr;
    return queues_[static_cast<size_t>(index)].get();
  }
  IParamValueQueue* VST3_CALL addParameterData(const ParamID& id, int32& index) override {
    for (size_t i = 0; i < usedCount_; ++i) {
      if (queues_[i]->getParameterId() == id) {
        index = static_cast<int32>(i);
        return queues_[i].get();
      }
    }
    if (usedCount_ >= queues_.size()) {
      queues_.push_back(std::make_unique<HostParamValueQueue>(id));
    } else {
      queues_[usedCount_]->reset(id);
    }
    index = static_cast<int32>(usedCount_);
    return queues_[usedCount_++].get();
  }

  void clear() { usedCount_ = 0; }

private:
  std::atomic<uint32> refCount_{1};
  std::vector<std::unique_ptr<HostParamValueQueue>> queues_;
  size_t usedCount_ = 0;
};

class HostEventList final : public IEventList {
public:
  tresult VST3_CALL queryInterface(const TUID _iid, void** obj) override {
    if (uidEqual(_iid, kIID_FUnknown) || uidEqual(_iid, kIID_IEventList)) {
      addRef();
      *obj = static_cast<IEventList*>(this);
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 VST3_CALL addRef() override { return ++refCount_; }
  uint32 VST3_CALL release() override { return --refCount_; }

  int32 VST3_CALL getEventCount() override { return static_cast<int32>(events_.size()); }
  tresult VST3_CALL getEvent(int32 index, Vst3Event& e) override {
    if (index < 0 || static_cast<size_t>(index) >= events_.size()) return kResultFalse;
    e = events_[static_cast<size_t>(index)];
    return kResultOk;
  }
  tresult VST3_CALL addEvent(Vst3Event& e) override {
    events_.push_back(e);
    return kResultOk;
  }

  void clear() { events_.clear(); }

private:
  std::atomic<uint32> refCount_{1};
  std::vector<Vst3Event> events_;
};

class HostApplication final : public IHostApplication {
public:
  tresult VST3_CALL queryInterface(const TUID _iid, void** obj) override {
    if (uidEqual(_iid, kIID_FUnknown) || uidEqual(_iid, kIID_IHostApplication)) {
      addRef();
      *obj = static_cast<IHostApplication*>(this);
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 VST3_CALL addRef() override { return ++refCount_; }
  uint32 VST3_CALL release() override { return --refCount_; }

  tresult VST3_CALL getName(String128 name) override {
    asciiToUtf16("Hexa VST3 Host", name, 128);
    return kResultOk;
  }
  tresult VST3_CALL createInstance(TUID, TUID, void** obj) override {
    if (obj) *obj = nullptr;
    return kNotImplemented;
  }

private:
  std::atomic<uint32> refCount_{1};
};

class HostPlugFrame final : public IPlugFrame {
public:
  tresult VST3_CALL queryInterface(const TUID _iid, void** obj) override {
    if (uidEqual(_iid, kIID_FUnknown) || uidEqual(_iid, kIID_IPlugFrame)) {
      addRef();
      *obj = static_cast<IPlugFrame*>(this);
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 VST3_CALL addRef() override { return ++refCount_; }
  uint32 VST3_CALL release() override { return --refCount_; }

  tresult VST3_CALL resizeView(IPlugView* view, ViewRect* newSize) override {
    if (!newSize) return kResultFalse;
    width = std::max(120, newSize->right - newSize->left);
    height = std::max(80, newSize->bottom - newSize->top);
#if defined(_WIN32)
    if (hwnd) {
      RECT rc{0, 0, width, height};
      AdjustWindowRect(&rc, WS_OVERLAPPEDWINDOW, FALSE);
      SetWindowPos(hwnd, nullptr, 0, 0, rc.right - rc.left, rc.bottom - rc.top, SWP_NOMOVE | SWP_NOZORDER);
    }
#endif
    if (view) view->onSize(newSize);
    return kResultOk;
  }

  int32 width = 760;
  int32 height = 500;
#if defined(_WIN32)
  HWND hwnd = nullptr;
#endif

private:
  std::atomic<uint32> refCount_{1};
};

// ============================================================================
// Abstract Plugin Instance
// ============================================================================
class PluginInstance {
public:
  uint32_t instanceId = 0;
  std::string format;
  std::string name;
  std::string vendor;
  std::string filePath;
  bool isInstrument = false;
  bool hasEditor = false;
  int32_t numInputs = 2;
  int32_t numOutputs = 2;
  int32_t latencySamples = 0;
  double sampleRate = 48000.0;
  int32_t maxBlockSize = 512;

  virtual ~PluginInstance() = default;
  virtual bool load(const std::string& path, double sr, int32_t bs, std::string& errOut) = 0;
  virtual void unload() = 0;
  virtual void process(
    uint32_t numFrames,
    const float* inL,
    const float* inR,
    float* outL,
    float* outR,
    const std::vector<MidiEventItem>& midi,
    double samplePosSamples,
    double bpm,
    bool isPlaying
  ) = 0;
  virtual void queueMidi(const std::vector<MidiEventItem>& midi) {
    std::lock_guard<std::mutex> lock(midiMutex_);
    pendingMidi_.insert(pendingMidi_.end(), midi.begin(), midi.end());
  }
  virtual bool setParameter(uint32_t paramId, double normalized) = 0;
  virtual std::vector<ParamDescriptor> getParameters() = 0;
  virtual bool openEditor(int32_t& outW, int32_t& outH, std::string& errOut, uintptr_t parentHwnd = 0) = 0;
  virtual void closeEditor() = 0;
  virtual std::string getStateBase64() = 0;
  virtual bool setStateBase64(const std::string& b64) = 0;

protected:
  std::vector<MidiEventItem> takePendingMidi() {
    std::lock_guard<std::mutex> lock(midiMutex_);
    std::vector<MidiEventItem> copy;
    copy.swap(pendingMidi_);
    return copy;
  }

  std::mutex midiMutex_;
  std::vector<MidiEventItem> pendingMidi_;
};

// ============================================================================
// Synthetic In-Process C++ Test Plugin (used for --self-test verification)
// ============================================================================
class SyntheticPluginInstance final : public PluginInstance {
public:
  explicit SyntheticPluginInstance(bool synthMode) : synthMode_(synthMode) {}
  ~SyntheticPluginInstance() override { unload(); }

  bool load(const std::string& path, double sr, int32_t bs, std::string&) override {
    filePath = path;
    sampleRate = sr > 1000.0 ? sr : 48000.0;
    maxBlockSize = std::max<int32_t>(64, bs);
    format = "VST3";
    vendor = "Hexa C++ Host";
    name = synthMode_ ? "Hexa SelfTest C++ Synth" : "Hexa SelfTest C++ FX";
    isInstrument = synthMode_;
    hasEditor = false;
    numInputs = 2;
    numOutputs = 2;
    drive_ = 0.25;
    level_ = 0.85;
    freqHz_ = 440.0;
    gate_ = 0.0;
    phase_ = 0.0;
    return true;
  }

  void unload() override {}

  void process(
    uint32_t numFrames,
    const float* inL,
    const float* inR,
    float* outL,
    float* outR,
    const std::vector<MidiEventItem>& midi,
    double, double, bool
  ) override {
    auto queued = takePendingMidi();
    auto handleMidi = [&](const MidiEventItem& ev) {
      uint8_t status = ev.status & 0xF0;
      if (status == 0x90 && ev.data2 > 0) {
        freqHz_ = 440.0 * std::pow(2.0, (static_cast<double>(ev.data1) - 69.0) / 12.0);
        gate_ = static_cast<double>(ev.data2) / 127.0;
      } else if (status == 0x80 || (status == 0x90 && ev.data2 == 0)) {
        gate_ = 0.0;
      }
    };
    for (const auto& ev : queued) handleMidi(ev);
    for (const auto& ev : midi) handleMidi(ev);

    const float g = static_cast<float>(0.5 + level_ * 0.75);
    const float sat = static_cast<float>(1.0 + drive_ * 3.0);
    const double phaseInc = (2.0 * 3.14159265358979323846 * freqHz_) / sampleRate;

    for (uint32_t i = 0; i < numFrames; ++i) {
      if (synthMode_) {
        float osc = static_cast<float>(std::sin(phase_) * gate_ * level_ * 0.35);
        phase_ += phaseInc;
        if (phase_ > 6.28318530717958647692) phase_ -= 6.28318530717958647692;
        outL[i] = osc + inL[i] * 0.5f;
        outR[i] = osc + inR[i] * 0.5f;
      } else {
        outL[i] = std::tanh(inL[i] * sat) * g;
        outR[i] = std::tanh(inR[i] * sat) * g;
      }
    }
  }

  bool setParameter(uint32_t paramId, double normalized) override {
    double v = std::clamp(normalized, 0.0, 1.0);
    if (paramId == 0) { level_ = v; return true; }
    if (paramId == 1) { drive_ = v; return true; }
    return false;
  }

  std::vector<ParamDescriptor> getParameters() override {
    return {
      {0, "Output", "gain", level_, 0.85, 0},
      {1, "Drive", "sat", drive_, 0.25, 0},
    };
  }

  bool openEditor(int32_t& outW, int32_t& outH, std::string& errOut, uintptr_t = 0) override {
    outW = 0;
    outH = 0;
    errOut = "SelfTest plugin uses inline Hexa parameter controls.";
    return false;
  }
  void closeEditor() override {}

  std::string getStateBase64() override {
    uint8_t buf[16];
    std::memcpy(buf, &level_, 8);
    std::memcpy(buf + 8, &drive_, 8);
    return base64Encode(buf, sizeof(buf));
  }

  bool setStateBase64(const std::string& b64) override {
    auto bytes = base64Decode(b64);
    if (bytes.size() != 16) return false;
    std::memcpy(&level_, bytes.data(), 8);
    std::memcpy(&drive_, bytes.data() + 8, 8);
    level_ = std::clamp(level_, 0.0, 1.0);
    drive_ = std::clamp(drive_, 0.0, 1.0);
    return true;
  }

private:
  bool synthMode_;
  double level_ = 0.85;
  double drive_ = 0.25;
  double freqHz_ = 440.0;
  double gate_ = 0.0;
  double phase_ = 0.0;
};

#if defined(_WIN32)
static void attachOwnerHwnd(HWND child, uintptr_t parentHwnd) {
  if (!child || !IsWindow(child) || parentHwnd == 0) return;
  HWND owner = reinterpret_cast<HWND>(parentHwnd);
  if (owner && IsWindow(owner)) {
    SetWindowLongPtrW(child, GWLP_HWNDPARENT, reinterpret_cast<LONG_PTR>(owner));
  }
}

static void bringWindowToFront(HWND hwnd) {
  if (!hwnd || !IsWindow(hwnd)) return;
  if (IsIconic(hwnd)) {
    ShowWindow(hwnd, SW_RESTORE);
  } else {
    ShowWindow(hwnd, SW_SHOW);
  }
  SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
  SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
  BringWindowToTop(hwnd);
  DWORD fgThread = GetWindowThreadProcessId(GetForegroundWindow(), nullptr);
  DWORD curThread = GetCurrentThreadId();
  if (fgThread && fgThread != curThread) {
    AttachThreadInput(fgThread, curThread, TRUE);
    SetForegroundWindow(hwnd);
    SetFocus(hwnd);
    AttachThreadInput(fgThread, curThread, FALSE);
  } else {
    SetForegroundWindow(hwnd);
    SetFocus(hwnd);
  }
}
#endif

// ============================================================================
// VST2 Plugin Instance
// ============================================================================
class Vst2PluginInstance final : public PluginInstance {
public:
  Vst2PluginInstance() { format = "VST2"; }
  ~Vst2PluginInstance() override { unload(); }

  static intptr_t VST2_CALL hostCallback(AEffect* effect, int32_t opcode, int32_t, intptr_t, void* ptr, float) {
    Vst2PluginInstance* self = effect ? static_cast<Vst2PluginInstance*>(effect->user) : nullptr;
    switch (opcode) {
      case kAudioMasterVersion:
        return 2400;
      case kAudioMasterCurrentId:
        return effect ? effect->uniqueID : 0;
      case kAudioMasterGetSampleRate:
        return self ? static_cast<intptr_t>(self->sampleRate) : 48000;
      case kAudioMasterGetBlockSize:
        return self ? static_cast<intptr_t>(self->maxBlockSize) : 512;
      case kAudioMasterGetInputLatency:
      case kAudioMasterGetOutputLatency:
        return 0;
      case kAudioMasterGetCurrentProcessLevel:
        return 2; // kVstProcessLevelRealtime
      case kAudioMasterGetAutomationState:
        return 1; // kVstAutomationOff
      case kAudioMasterGetTime:
        if (self) return reinterpret_cast<intptr_t>(&self->timeInfo_);
        return 0;
      case kAudioMasterGetVendorString:
        if (ptr) std::strncpy(static_cast<char*>(ptr), "Hexa Studio", 63);
        return 1;
      case kAudioMasterGetProductString:
        if (ptr) std::strncpy(static_cast<char*>(ptr), "Hexa DAW VST2 Bridge", 63);
        return 1;
      case kAudioMasterGetVendorVersion:
        return 200;
      case kAudioMasterGetLanguage:
        return 1; // kVstLangEnglish
      case kAudioMasterCanDo: {
        const char* cap = static_cast<const char*>(ptr);
        if (!cap) return 0;
        if (std::strcmp(cap, "sendVstEvents") == 0 ||
            std::strcmp(cap, "sendVstMidiEvent") == 0 ||
            std::strcmp(cap, "sendVstTimeInfo") == 0 ||
            std::strcmp(cap, "receiveVstEvents") == 0 ||
            std::strcmp(cap, "receiveVstMidiEvent") == 0 ||
            std::strcmp(cap, "startStopProcess") == 0 ||
            std::strcmp(cap, "sizeWindow") == 0 ||
            std::strcmp(cap, "supplyIdle") == 0) {
          return 1;
        }
        return 0;
      }
      case kAudioMasterSizeWindow:
        return 1;
      default:
        return 0;
    }
  }

  bool load(const std::string& path, double sr, int32_t bs, std::string& errOut) override {
    filePath = path;
    sampleRate = sr > 1000.0 ? sr : 48000.0;
    maxBlockSize = std::max<int32_t>(64, std::min<int32_t>(bs, 4096));

    std::string libPath = path;
#if defined(__APPLE__)
    if (fs::is_directory(path)) {
      fs::path macosDir = fs::path(path) / "Contents" / "MacOS";
      if (fs::exists(macosDir)) {
        for (const auto& entry : fs::directory_iterator(macosDir)) {
          if (entry.is_regular_file()) {
            libPath = entry.path().string();
            break;
          }
        }
      }
    }
#endif

    if (!lib_.load(libPath, errOut)) return false;

    auto entry = reinterpret_cast<Vst2EntryProc>(lib_.getSymbol("VSTPluginMain"));
    if (!entry) entry = reinterpret_cast<Vst2EntryProc>(lib_.getSymbol("main"));
    if (!entry) entry = reinterpret_cast<Vst2EntryProc>(lib_.getSymbol("main_macho"));
    if (!entry) {
      errOut = "Missing VSTPluginMain / main entry point in VST2 library";
      lib_.unload();
      return false;
    }

    effect_ = entry(&Vst2PluginInstance::hostCallback);
    if (!effect_ || effect_->magic != kVstMagic) {
      errOut = "Plugin did not return a valid VST2 AEffect struct";
      effect_ = nullptr;
      lib_.unload();
      return false;
    }

    effect_->user = this;
    dispatch(kEffOpen, 0, 0, nullptr, 0.0f);
    dispatch(kEffSetSampleRate, 0, 0, nullptr, static_cast<float>(sampleRate));
    dispatch(kEffSetBlockSize, 0, maxBlockSize, nullptr, 0.0f);
    dispatch(kEffMainsChanged, 0, 1, nullptr, 0.0f);
    dispatch(kEffStartProcess, 0, 0, nullptr, 0.0f);

    char nameBuf[128] = {0};
    char vendorBuf[128] = {0};
    dispatch(kEffGetEffectName, 0, 0, nameBuf, 0.0f);
    if (nameBuf[0] == '\0') dispatch(kEffGetProductString, 0, 0, nameBuf, 0.0f);
    dispatch(kEffGetVendorString, 0, 0, vendorBuf, 0.0f);

    name = nameBuf[0] ? std::string(nameBuf) : fs::path(path).stem().string();
    vendor = vendorBuf[0] ? std::string(vendorBuf) : "External VST2";
    isInstrument = (effect_->flags & kEffFlagsIsSynth) != 0;
    hasEditor = (effect_->flags & kEffFlagsHasEditor) != 0;
    numInputs = std::max<int32_t>(0, effect_->numInputs);
    numOutputs = std::max<int32_t>(2, effect_->numOutputs);
    latencySamples = std::max<int32_t>(0, effect_->initialDelay);

    inBufs_.assign(static_cast<size_t>(std::max<int32_t>(2, numInputs)), std::vector<float>(static_cast<size_t>(maxBlockSize), 0.0f));
    outBufs_.assign(static_cast<size_t>(std::max<int32_t>(2, numOutputs)), std::vector<float>(static_cast<size_t>(maxBlockSize), 0.0f));
    inPtrs_.resize(inBufs_.size());
    outPtrs_.resize(outBufs_.size());
    for (size_t c = 0; c < inBufs_.size(); ++c) inPtrs_[c] = inBufs_[c].data();
    for (size_t c = 0; c < outBufs_.size(); ++c) outPtrs_[c] = outBufs_[c].data();

    std::fprintf(stderr, "[hexa-vst-bridge] LOAD VST2 name=%s sr=%.0f bs=%d in=%d out=%d pdc=%d\n",
                 name.c_str(), sampleRate, maxBlockSize, numInputs, numOutputs, latencySamples);
    return true;
  }

  void unload() override {
    closeEditor();
    if (effect_) {
      dispatch(kEffStopProcess, 0, 0, nullptr, 0.0f);
      dispatch(kEffMainsChanged, 0, 0, nullptr, 0.0f);
      dispatch(kEffClose, 0, 0, nullptr, 0.0f);
      effect_ = nullptr;
    }
    lib_.unload();
  }

  void process(
    uint32_t numFrames,
    const float* inL,
    const float* inR,
    float* outL,
    float* outR,
    const std::vector<MidiEventItem>& midi,
    double samplePosSamples,
    double bpm,
    bool isPlaying
  ) override {
    if (!effect_ || numFrames == 0) {
      std::fill_n(outL, numFrames, 0.0f);
      std::fill_n(outR, numFrames, 0.0f);
      return;
    }

    ScopedDenormalGuard denormGuard;
    std::lock_guard<std::mutex> lock(dspMutex_);
    auto queued = takePendingMidi();
    std::vector<MidiEventItem> allMidi;
    allMidi.reserve(queued.size() + midi.size());
    allMidi.insert(allMidi.end(), queued.begin(), queued.end());
    allMidi.insert(allMidi.end(), midi.begin(), midi.end());

    const uint32_t chunkCap = static_cast<uint32_t>(std::max<int32_t>(64, maxBlockSize));

    for (uint32_t offset = 0; offset < numFrames; offset += chunkCap) {
      const uint32_t n = std::min<uint32_t>(chunkCap, numFrames - offset);
      const double curSamplePos = samplePosSamples + static_cast<double>(offset);

      timeInfo_.samplePos = curSamplePos;
      timeInfo_.sampleRate = sampleRate;
      timeInfo_.tempo = bpm > 1.0 ? bpm : 120.0;
      timeInfo_.ppqPos = (curSamplePos / sampleRate) * (timeInfo_.tempo / 60.0);
      timeInfo_.timeSigNumerator = 4;
      timeInfo_.timeSigDenominator = 4;
      timeInfo_.flags = (1 << 9) | (1 << 10) | (isPlaying ? (1 << 1) : 0);

      VstEvents vstEvents{};
      VstMidiEvent midiStorage[256]{};
      size_t count = 0;
      for (const auto& ev : allMidi) {
        if (count >= 256) break;
        const bool inFirstChunk = offset == 0 && ev.deltaFrames < n;
        const bool inCurChunk = ev.deltaFrames >= offset && ev.deltaFrames < offset + n;
        const bool clampedTail = (offset + n >= numFrames) && ev.deltaFrames >= numFrames;
        if (!inFirstChunk && !inCurChunk && !clampedTail) continue;
        uint32_t localDelta = (ev.deltaFrames >= offset) ? std::min<uint32_t>(ev.deltaFrames - offset, n - 1) : 0;
        midiStorage[count].type = kVstMidiType;
        midiStorage[count].byteSize = sizeof(VstMidiEvent);
        midiStorage[count].deltaFrames = static_cast<int32_t>(localDelta);
        midiStorage[count].midiData[0] = static_cast<char>(ev.status);
        midiStorage[count].midiData[1] = static_cast<char>(ev.data1);
        midiStorage[count].midiData[2] = static_cast<char>(ev.data2);
        midiStorage[count].midiData[3] = 0;
        vstEvents.events[count] = reinterpret_cast<VstEvent*>(&midiStorage[count]);
        count++;
      }
      if (count > 0) {
        vstEvents.numEvents = static_cast<int32_t>(count);
        dispatch(kEffProcessEvents, 0, 0, &vstEvents, 0.0f);
      }

      for (size_t c = 0; c < inBufs_.size(); ++c) {
        if (!isInstrument && c == 0 && numInputs >= 1) {
          for (uint32_t i = 0; i < n; ++i) inBufs_[c][i] = sanitizeSample(inL[offset + i]);
        } else if (!isInstrument && c == 1 && numInputs >= 2) {
          for (uint32_t i = 0; i < n; ++i) inBufs_[c][i] = sanitizeSample(inR[offset + i]);
        } else if (!isInstrument && c == 1 && numInputs == 1) {
          for (uint32_t i = 0; i < n; ++i) inBufs_[c][i] = sanitizeSample(inL[offset + i]);
        } else {
          std::fill_n(inBufs_[c].data(), n, 0.0f);
        }
      }
      for (auto& buf : outBufs_) std::fill_n(buf.data(), n, 0.0f);

      if ((effect_->flags & kEffFlagsCanReplacing) != 0 && effect_->processReplacing) {
        effect_->processReplacing(effect_, inPtrs_.data(), outPtrs_.data(), static_cast<int32_t>(n));
      } else if (effect_->process) {
        effect_->process(effect_, inPtrs_.data(), outPtrs_.data(), static_cast<int32_t>(n));
      }

      const float* srcR = outBufs_.size() > 1 ? outBufs_[1].data() : outBufs_[0].data();
      for (uint32_t i = 0; i < n; ++i) {
        outL[offset + i] = sanitizeSample(outBufs_[0][i]);
        outR[offset + i] = sanitizeSample(srcR[i]);
      }
    }
  }

  bool setParameter(uint32_t paramId, double normalized) override {
    if (!effect_ || !effect_->setParameter) return false;
    if (static_cast<int32_t>(paramId) >= effect_->numParams) return false;
    float v = static_cast<float>(std::clamp(normalized, 0.0, 1.0));
    std::lock_guard<std::mutex> lock(dspMutex_);
    effect_->setParameter(effect_, static_cast<int32_t>(paramId), v);
    return true;
  }

  std::vector<ParamDescriptor> getParameters() override {
    std::vector<ParamDescriptor> out;
    if (!effect_) return out;
    int32_t count = std::min<int32_t>(effect_->numParams, 64);
    for (int32_t i = 0; i < count; ++i) {
      char pName[64] = {0};
      char pLabel[64] = {0};
      dispatch(kEffGetParamName, i, 0, pName, 0.0f);
      dispatch(kEffGetParamLabel, i, 0, pLabel, 0.0f);
      float val = effect_->getParameter ? effect_->getParameter(effect_, i) : 0.0f;
      ParamDescriptor desc;
      desc.id = static_cast<uint32_t>(i);
      desc.name = pName[0] ? std::string(pName) : ("Param " + std::to_string(i + 1));
      desc.label = std::string(pLabel);
      desc.value = std::clamp(static_cast<double>(val), 0.0, 1.0);
      desc.defaultValue = desc.value;
      out.push_back(std::move(desc));
    }
    return out;
  }

  bool openEditor(int32_t& outW, int32_t& outH, std::string& errOut, uintptr_t parentHwnd = 0) override {
    if (!effect_ || !hasEditor) {
      errOut = "Plugin does not expose a native VST2 editor window.";
      return false;
    }
#if defined(_WIN32)
    if (editorThread_.joinable()) {
      if (editorHwnd_ && IsWindow(editorHwnd_)) {
        attachOwnerHwnd(editorHwnd_, parentHwnd);
        outW = editorW_;
        outH = editorH_;
        bringWindowToFront(editorHwnd_);
        return true;
      }
      editorStop_.store(true);
      editorThread_.join();
    }
    editorReady_.store(false);
    editorStop_.store(false);
    editorOk_ = false;
    editorThread_ = std::thread([this, parentHwnd]() {
      OleInitialize(nullptr);
      WNDCLASSEXW wc{};
      wc.cbSize = sizeof(wc);
      wc.lpfnWndProc = DefWindowProcW;
      wc.hInstance = GetModuleHandleW(nullptr);
      wc.lpszClassName = L"HexaVst2HostWindow";
      RegisterClassExW(&wc);

      VstRect* rect = nullptr;
      dispatch(kEffEditGetRect, 0, 0, &rect, 0.0f);
      int w = rect ? std::max(240, rect->right - rect->left) : 760;
      int h = rect ? std::max(160, rect->bottom - rect->top) : 500;
      editorW_ = w;
      editorH_ = h;

      RECT winRc{0, 0, w, h};
      AdjustWindowRect(&winRc, WS_OVERLAPPEDWINDOW, FALSE);
      editorHwnd_ = CreateWindowExW(
        0,
        L"HexaVst2HostWindow",
        L"Hexa VST2 Plugin",
        WS_OVERLAPPEDWINDOW | WS_VISIBLE,
        CW_USEDEFAULT, CW_USEDEFAULT,
        winRc.right - winRc.left, winRc.bottom - winRc.top,
        nullptr, nullptr, GetModuleHandleW(nullptr), nullptr
      );

      if (editorHwnd_) {
        attachOwnerHwnd(editorHwnd_, parentHwnd);
        dispatch(kEffEditOpen, 0, 0, editorHwnd_, 0.0f);
        dispatch(kEffEditGetRect, 0, 0, &rect, 0.0f);
        if (rect) {
          editorW_ = std::max(240, rect->right - rect->left);
          editorH_ = std::max(160, rect->bottom - rect->top);
          RECT adj{0, 0, editorW_, editorH_};
          AdjustWindowRect(&adj, WS_OVERLAPPEDWINDOW, FALSE);
          SetWindowPos(editorHwnd_, nullptr, 0, 0, adj.right - adj.left, adj.bottom - adj.top, SWP_NOMOVE | SWP_NOZORDER);
        }
        bringWindowToFront(editorHwnd_);
        editorOk_ = true;
      }
      {
        std::lock_guard<std::mutex> lk(editorCvMutex_);
        editorReady_.store(true);
      }
      editorCv_.notify_all();

      MSG msg;
      SetTimer(editorHwnd_, 1, 30, nullptr);
      while (!editorStop_.load() && editorHwnd_ && IsWindow(editorHwnd_)) {
        while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
          if (msg.message == WM_QUIT) {
            editorStop_.store(true);
            break;
          }
          TranslateMessage(&msg);
          DispatchMessageW(&msg);
        }
        dispatch(kEffEditIdle, 0, 0, nullptr, 0.0f);
        Sleep(20);
      }

      if (effect_) dispatch(kEffEditClose, 0, 0, nullptr, 0.0f);
      if (editorHwnd_) {
        DestroyWindow(editorHwnd_);
        editorHwnd_ = nullptr;
      }
      OleUninitialize();
    });

    std::unique_lock<std::mutex> lk(editorCvMutex_);
    editorCv_.wait(lk, [this]() { return editorReady_.load(); });
    outW = editorW_;
    outH = editorH_;
    if (!editorOk_) {
      errOut = "Failed to initialize Win32 VST2 editor window.";
      return false;
    }
    return true;
#else
    (void)parentHwnd;
    outW = 0;
    outH = 0;
    errOut = "Native VST2 HWND editor hosting is available on Windows desktop builds.";
    return false;
#endif
  }

  void closeEditor() override {
#if defined(_WIN32)
    editorStop_.store(true);
    if (editorHwnd_) PostMessageW(editorHwnd_, WM_CLOSE, 0, 0);
    if (editorThread_.joinable()) editorThread_.join();
#endif
  }

  std::string getStateBase64() override {
    if (!effect_) return "";
    std::lock_guard<std::mutex> lock(dspMutex_);
    if ((effect_->flags & kEffFlagsProgramChunks) != 0) {
      void* chunkPtr = nullptr;
      intptr_t size = dispatch(kEffGetChunk, 0, 0, &chunkPtr, 0.0f);
      if (chunkPtr && size > 0) {
        std::fprintf(stderr, "[hexa-vst-bridge] SAVE VST2 bank chunk name=%s bytes=%lld\n",
                     name.c_str(), static_cast<long long>(size));
        return "CHUNK:" + base64Encode(static_cast<const uint8_t*>(chunkPtr), static_cast<size_t>(size));
      }
      // Fallback to single program chunk (index=1) if plugin refuses bank chunk
      chunkPtr = nullptr;
      size = dispatch(kEffGetChunk, 1, 1, &chunkPtr, 0.0f);
      if (chunkPtr && size > 0) {
        std::fprintf(stderr, "[hexa-vst-bridge] SAVE VST2 prog chunk name=%s bytes=%lld\n",
                     name.c_str(), static_cast<long long>(size));
        return "PROGCHUNK:" + base64Encode(static_cast<const uint8_t*>(chunkPtr), static_cast<size_t>(size));
      }
    }
    std::vector<float> vals;
    int32_t count = std::min<int32_t>(effect_->numParams, 256);
    vals.reserve(static_cast<size_t>(count));
    for (int32_t i = 0; i < count; ++i) {
      vals.push_back(effect_->getParameter ? effect_->getParameter(effect_, i) : 0.0f);
    }
    std::fprintf(stderr, "[hexa-vst-bridge] SAVE VST2 params name=%s count=%d\n",
                 name.c_str(), count);
    return "PARAMS:" + base64Encode(reinterpret_cast<const uint8_t*>(vals.data()), vals.size() * sizeof(float));
  }

  bool setStateBase64(const std::string& state) override {
    if (!effect_ || state.empty()) return false;
    std::lock_guard<std::mutex> lock(dspMutex_);
    if (state.rfind("CHUNK:", 0) == 0) {
      auto bytes = base64Decode(state.substr(6));
      if (!bytes.empty()) {
        dispatch(kEffMainsChanged, 0, 0, nullptr, 0.0f);
        dispatch(kEffSetChunk, 0, static_cast<intptr_t>(bytes.size()), bytes.data(), 0.0f);
        dispatch(kEffMainsChanged, 0, 1, nullptr, 0.0f);
        latencySamples = std::max<int32_t>(0, effect_->initialDelay);
        std::fprintf(stderr, "[hexa-vst-bridge] RESTORE VST2 bank chunk name=%s bytes=%zu\n",
                     name.c_str(), bytes.size());
        return true;
      }
    } else if (state.rfind("PROGCHUNK:", 0) == 0) {
      auto bytes = base64Decode(state.substr(10));
      if (!bytes.empty()) {
        dispatch(kEffMainsChanged, 0, 0, nullptr, 0.0f);
        dispatch(kEffSetChunk, 1, static_cast<intptr_t>(bytes.size()), bytes.data(), 0.0f);
        dispatch(kEffMainsChanged, 0, 1, nullptr, 0.0f);
        latencySamples = std::max<int32_t>(0, effect_->initialDelay);
        std::fprintf(stderr, "[hexa-vst-bridge] RESTORE VST2 prog chunk name=%s bytes=%zu\n",
                     name.c_str(), bytes.size());
        return true;
      }
    } else if (state.rfind("PARAMS:", 0) == 0) {
      auto bytes = base64Decode(state.substr(7));
      size_t count = bytes.size() / sizeof(float);
      const float* vals = reinterpret_cast<const float*>(bytes.data());
      for (size_t i = 0; i < count && i < static_cast<size_t>(effect_->numParams); ++i) {
        if (effect_->setParameter) effect_->setParameter(effect_, static_cast<int32_t>(i), vals[i]);
      }
      latencySamples = std::max<int32_t>(0, effect_->initialDelay);
      std::fprintf(stderr, "[hexa-vst-bridge] RESTORE VST2 params name=%s count=%zu\n",
                   name.c_str(), count);
      return true;
    }
    std::fprintf(stderr, "[hexa-vst-bridge] WARN VST2 state restore failed name=%s\n", name.c_str());
    return false;
  }

private:
  intptr_t dispatch(int32_t opcode, int32_t index, intptr_t value, void* ptr, float opt) {
    if (!effect_ || !effect_->dispatcher) return 0;
    return effect_->dispatcher(effect_, opcode, index, value, ptr, opt);
  }

  DynamicLib lib_;
  AEffect* effect_ = nullptr;
  VstTimeInfo timeInfo_{};
  std::mutex dspMutex_;
  std::vector<std::vector<float>> inBufs_;
  std::vector<std::vector<float>> outBufs_;
  std::vector<float*> inPtrs_;
  std::vector<float*> outPtrs_;

#if defined(_WIN32)
  std::thread editorThread_;
  std::atomic<bool> editorReady_{false};
  std::atomic<bool> editorStop_{false};
  bool editorOk_ = false;
  std::mutex editorCvMutex_;
  std::condition_variable editorCv_;
  HWND editorHwnd_ = nullptr;
  int32_t editorW_ = 760;
  int32_t editorH_ = 500;
#endif
};

// ============================================================================
// VST3 Plugin Instance
// ============================================================================
class Vst3PluginInstance final : public PluginInstance {
public:
  Vst3PluginInstance() { format = "VST3"; }
  ~Vst3PluginInstance() override { unload(); }

  static std::string resolveVst3Binary(const std::string& bundleOrFile) {
    fs::path p(bundleOrFile);
    if (fs::is_regular_file(p)) return p.string();
    if (!fs::is_directory(p)) return bundleOrFile;

    std::vector<fs::path> candidates;
#if defined(_WIN32)
    candidates.push_back(p / "Contents" / "x86_64-win");
#elif defined(__APPLE__)
    candidates.push_back(p / "Contents" / "MacOS");
#else
    candidates.push_back(p / "Contents" / "x86_64-linux");
#endif
    for (const auto& dir : candidates) {
      if (fs::exists(dir) && fs::is_directory(dir)) {
        for (const auto& entry : fs::directory_iterator(dir)) {
          if (entry.is_regular_file()) {
            return entry.path().string();
          }
        }
      }
    }
    return bundleOrFile;
  }

  bool load(const std::string& path, double sr, int32_t bs, std::string& errOut) override {
    filePath = path;
    sampleRate = sr > 1000.0 ? sr : 48000.0;
    maxBlockSize = std::max<int32_t>(64, std::min<int32_t>(bs, 4096));

    std::string binPath = resolveVst3Binary(path);
    if (!lib_.load(binPath, errOut)) return false;

    using ModuleEntryProc = bool(VST3_CALL*)(void*);
    using InitDllProc = bool(VST3_CALL*)();
    if (auto initFn = reinterpret_cast<InitDllProc>(lib_.getSymbol("InitDll"))) initFn();
#if !defined(_WIN32)
    if (auto modFn = reinterpret_cast<ModuleEntryProc>(lib_.getSymbol("ModuleEntry"))) modFn(nullptr);
#else
    (void)sizeof(ModuleEntryProc);
#endif

    auto getFactory = reinterpret_cast<GetFactoryProc>(lib_.getSymbol("GetPluginFactory"));
    if (!getFactory) {
      errOut = "Missing GetPluginFactory symbol in VST3 binary";
      lib_.unload();
      return false;
    }

    factory_ = getFactory();
    if (!factory_) {
      errOut = "VST3 GetPluginFactory returned null";
      lib_.unload();
      return false;
    }

    PFactoryInfo fInfo{};
    if (factory_->getFactoryInfo(&fInfo) == kResultOk && fInfo.vendor[0]) {
      vendor = fInfo.vendor;
    } else {
      vendor = "External VST3";
    }

    int32 count = factory_->countClasses();
    TUID targetCid{};
    bool foundClass = false;
    for (int32 i = 0; i < count; ++i) {
      PClassInfo cInfo{};
      if (factory_->getClassInfo(i, &cInfo) == kResultOk) {
        if (std::strcmp(cInfo.category, "Audio Module Class") == 0) {
          std::memcpy(targetCid, cInfo.cid, 16);
          name = cInfo.name[0] ? std::string(cInfo.name) : fs::path(path).stem().string();
          foundClass = true;
          break;
        }
      }
    }

    if (!foundClass) {
      errOut = "No Audio Module Class found inside VST3 bundle";
      unload();
      return false;
    }

    IPluginFactory2* factory2 = nullptr;
    if (factory_->queryInterface(kIID_IPluginFactory2, reinterpret_cast<void**>(&factory2)) == kResultOk && factory2) {
      PClassInfo2 cInfo2{};
      if (factory2->getClassInfo2(0, &cInfo2) == kResultOk) {
        if (std::strstr(cInfo2.subCategories, "Instrument") != nullptr) isInstrument = true;
        if (cInfo2.vendor[0]) vendor = cInfo2.vendor;
      }
      factory2->release();
    }

    if (factory_->createInstance(targetCid, kIID_IComponent, reinterpret_cast<void**>(&component_)) != kResultOk || !component_) {
      errOut = "Failed to create VST3 IComponent instance";
      unload();
      return false;
    }

    if (component_->initialize(&hostApp_) != kResultOk) {
      errOut = "VST3 IComponent::initialize failed";
      unload();
      return false;
    }

    if (component_->queryInterface(kIID_IAudioProcessor, reinterpret_cast<void**>(&processor_)) != kResultOk || !processor_) {
      errOut = "VST3 component does not implement IAudioProcessor";
      unload();
      return false;
    }

    if (component_->queryInterface(kIID_IEditController, reinterpret_cast<void**>(&controller_)) != kResultOk || !controller_) {
      TUID ctrlCid{};
      if (component_->getControllerClassId(ctrlCid) == kResultOk) {
        if (factory_->createInstance(ctrlCid, kIID_IEditController, reinterpret_cast<void**>(&controller_)) == kResultOk && controller_) {
          controller_->initialize(&hostApp_);
          separateController_ = true;
          IConnectionPoint* compCp = nullptr;
          IConnectionPoint* ctrlCp = nullptr;
          if (component_->queryInterface(kIID_IConnectionPoint, reinterpret_cast<void**>(&compCp)) == kResultOk &&
              controller_->queryInterface(kIID_IConnectionPoint, reinterpret_cast<void**>(&ctrlCp)) == kResultOk) {
            compCp->connect(ctrlCp);
            ctrlCp->connect(compCp);
          }
          if (compCp) compCp->release();
          if (ctrlCp) ctrlCp->release();
        }
      }
    }

    // Activate main stereo/mono buses, deactivate auxiliary/sidechain buses cleanly
    constexpr SpeakerArrangement kSpeakerMono = 0x80000ULL; // kSpeakerM
    int32 audioIns = component_->getBusCount(0, 0);
    int32 audioOuts = component_->getBusCount(0, 1);
    int32 eventIns = component_->getBusCount(1, 0);
    if (eventIns > 0) isInstrument = true;

    for (int32 i = 0; i < audioIns; ++i) component_->activateBus(0, 0, i, i == 0 ? 1 : 0);
    for (int32 i = 0; i < audioOuts; ++i) component_->activateBus(0, 1, i, i == 0 ? 1 : 0);
    for (int32 i = 0; i < eventIns; ++i) component_->activateBus(1, 0, i, i == 0 ? 1 : 0);

    auto tryBus = [&](SpeakerArrangement inArr, SpeakerArrangement outArr) -> bool {
      return processor_->setBusArrangements(
               audioIns > 0 ? &inArr : nullptr, audioIns > 0 ? 1 : 0,
               audioOuts > 0 ? &outArr : nullptr, audioOuts > 0 ? 1 : 0) == kResultOk;
    };
    if (!tryBus(kSpeakerStereo, kSpeakerStereo)) {
      if (!tryBus(kSpeakerMono, kSpeakerStereo)) {
        if (!tryBus(kSpeakerStereo, kSpeakerMono)) {
          tryBus(kSpeakerMono, kSpeakerMono);
        }
      }
    }

    SpeakerArrangement actualIn = audioIns > 0 ? kSpeakerStereo : 0ULL;
    SpeakerArrangement actualOut = audioOuts > 0 ? kSpeakerStereo : 0ULL;
    if (audioIns > 0 && processor_->getBusArrangement(0, 0, actualIn) != kResultOk) {
      actualIn = kSpeakerStereo;
    }
    if (audioOuts > 0 && processor_->getBusArrangement(1, 0, actualOut) != kResultOk) {
      actualOut = kSpeakerStereo;
    }
    negotiatedInCh_ = audioIns > 0 ? std::clamp(countSpeakerBits(actualIn), 1, 8) : 0;
    negotiatedOutCh_ = audioOuts > 0 ? std::clamp(countSpeakerBits(actualOut), 1, 8) : 0;
    numInputs = negotiatedInCh_;
    numOutputs = negotiatedOutCh_;

    ProcessSetup setup{};
    setup.processMode = 0; // kRealtime
    setup.symbolicSampleSize = 0; // kSample32
    setup.maxSamplesPerBlock = maxBlockSize;
    setup.sampleRate = sampleRate;
    if (processor_->setupProcessing(setup) != kResultOk) {
      errOut = "VST3 IAudioProcessor::setupProcessing failed";
      unload();
      return false;
    }

    component_->setActive(1);
    processor_->setProcessing(1);
    latencySamples = static_cast<int32_t>(processor_->getLatencySamples());

    if (controller_) {
      MemoryBStream* syncStream = new MemoryBStream();
      if (component_->getState(syncStream) == kResultOk) {
        syncStream->seek(0, 0, nullptr);
        controller_->setComponentState(syncStream);
      }
      syncStream->release();

      IPlugView* probeView = static_cast<IPlugView*>(controller_->createView("editor"));
      if (probeView) {
        hasEditor = true;
        probeView->release();
      }
    }

    inBufs_.assign(static_cast<size_t>(std::max<int32_t>(2, negotiatedInCh_)), std::vector<float>(static_cast<size_t>(maxBlockSize), 0.0f));
    outBufs_.assign(static_cast<size_t>(std::max<int32_t>(2, negotiatedOutCh_)), std::vector<float>(static_cast<size_t>(maxBlockSize), 0.0f));
    inPtrs_.resize(inBufs_.size());
    outPtrs_.resize(outBufs_.size());
    for (size_t c = 0; c < inBufs_.size(); ++c) inPtrs_[c] = inBufs_[c].data();
    for (size_t c = 0; c < outBufs_.size(); ++c) outPtrs_[c] = outBufs_[c].data();

    std::fprintf(stderr, "[hexa-vst-bridge] LOAD VST3 name=%s sr=%.0f bs=%d in=%d out=%d pdc=%d\n",
                 name.c_str(), sampleRate, maxBlockSize, numInputs, numOutputs, latencySamples);
    return true;
  }

  void unload() override {
    closeEditor();
    if (processor_) {
      processor_->setProcessing(0);
      processor_->release();
      processor_ = nullptr;
    }
    if (component_) {
      component_->setActive(0);
    }
    if (controller_) {
      if (separateController_) controller_->terminate();
      controller_->release();
      controller_ = nullptr;
    }
    if (component_) {
      component_->terminate();
      component_->release();
      component_ = nullptr;
    }
    if (factory_) {
      factory_->release();
      factory_ = nullptr;
    }
    using ExitDllProc = bool(VST3_CALL*)();
    if (auto exitFn = reinterpret_cast<ExitDllProc>(lib_.getSymbol("ExitDll"))) exitFn();
    lib_.unload();
  }

  void process(
    uint32_t numFrames,
    const float* inL,
    const float* inR,
    float* outL,
    float* outR,
    const std::vector<MidiEventItem>& midi,
    double samplePosSamples,
    double bpm,
    bool isPlaying
  ) override {
    if (!processor_ || numFrames == 0) {
      std::fill_n(outL, numFrames, 0.0f);
      std::fill_n(outR, numFrames, 0.0f);
      return;
    }

    ScopedDenormalGuard denormGuard;
    std::lock_guard<std::mutex> lock(dspMutex_);
    auto queued = takePendingMidi();
    const uint32_t chunkCap = static_cast<uint32_t>(std::max<int32_t>(64, maxBlockSize));

    for (uint32_t offset = 0; offset < numFrames; offset += chunkCap) {
      const uint32_t n = std::min<uint32_t>(chunkCap, numFrames - offset);
      const double curSamplePos = samplePosSamples + static_cast<double>(offset);

      for (size_t c = 0; c < inBufs_.size(); ++c) {
        if (!isInstrument && c == 0 && negotiatedInCh_ >= 1) {
          for (uint32_t i = 0; i < n; ++i) inBufs_[c][i] = sanitizeSample(inL[offset + i]);
        } else if (!isInstrument && c == 1 && negotiatedInCh_ >= 2) {
          for (uint32_t i = 0; i < n; ++i) inBufs_[c][i] = sanitizeSample(inR[offset + i]);
        } else {
          std::fill_n(inBufs_[c].data(), n, 0.0f);
        }
      }
      for (auto& buf : outBufs_) std::fill_n(buf.data(), n, 0.0f);

      eventList_.clear();
      auto pushMidi = [&](const MidiEventItem& ev) {
        const bool inCurChunk = ev.deltaFrames >= offset && ev.deltaFrames < offset + n;
        const bool clampedTail = (offset + n >= numFrames) && ev.deltaFrames >= numFrames;
        if (!inCurChunk && !clampedTail) return;
        const int32 localDelta = static_cast<int32>(
          (ev.deltaFrames >= offset) ? std::min<uint32_t>(ev.deltaFrames - offset, n - 1) : 0
        );
        uint8_t st = ev.status & 0xF0;
        uint8_t ch = ev.status & 0x0F;
        if (st == 0x90 && ev.data2 > 0) {
          Vst3Event e{};
          e.type = 0; // kNoteOnEvent
          e.sampleOffset = localDelta;
          e.noteOn.channel = ch;
          e.noteOn.pitch = ev.data1;
          e.noteOn.velocity = static_cast<float>(ev.data2) / 127.0f;
          e.noteOn.noteId = -1;
          eventList_.addEvent(e);
        } else if (st == 0x80 || (st == 0x90 && ev.data2 == 0)) {
          Vst3Event e{};
          e.type = 1; // kNoteOffEvent
          e.sampleOffset = localDelta;
          e.noteOff.channel = ch;
          e.noteOff.pitch = ev.data1;
          e.noteOff.velocity = static_cast<float>(ev.data2) / 127.0f;
          e.noteOff.noteId = -1;
          eventList_.addEvent(e);
        }
      };
      for (const auto& ev : queued) pushMidi(ev);
      for (const auto& ev : midi) pushMidi(ev);

      AudioBusBuffers inBus{};
      inBus.numChannels = negotiatedInCh_;
      inBus.channelBuffers32 = inPtrs_.data();

      AudioBusBuffers outBus{};
      outBus.numChannels = negotiatedOutCh_;
      outBus.channelBuffers32 = outPtrs_.data();

      ProcessContext ctx{};
      ctx.state = (isPlaying ? 1u : 0u) | (1u << 10) | (1u << 9);
      ctx.sampleRate = sampleRate;
      ctx.projectTimeSamples = static_cast<int64>(curSamplePos);
      ctx.tempo = bpm > 1.0 ? bpm : 120.0;
      ctx.projectTimeMusic = (curSamplePos / sampleRate) * (ctx.tempo / 60.0);
      ctx.timeSigNumerator = 4;
      ctx.timeSigDenominator = 4;

      ProcessData data{};
      data.processMode = 0;
      data.symbolicSampleSize = 0;
      data.numSamples = static_cast<int32>(n);
      data.numInputs = negotiatedInCh_ > 0 ? 1 : 0;
      data.numOutputs = negotiatedOutCh_ > 0 ? 1 : 0;
      data.inputs = negotiatedInCh_ > 0 ? &inBus : nullptr;
      data.outputs = negotiatedOutCh_ > 0 ? &outBus : nullptr;
      data.inputParameterChanges = &paramChanges_;
      data.inputEvents = &eventList_;
      data.processContext = &ctx;

      processor_->process(data);
      paramChanges_.clear();

      if (negotiatedOutCh_ == 0) {
        std::fill_n(outL + offset, n, 0.0f);
        std::fill_n(outR + offset, n, 0.0f);
      } else {
        const float* srcR = (negotiatedOutCh_ > 1 && outBufs_.size() > 1) ? outBufs_[1].data() : outBufs_[0].data();
        for (uint32_t i = 0; i < n; ++i) {
          outL[offset + i] = sanitizeSample(outBufs_[0][i]);
          outR[offset + i] = sanitizeSample(srcR[i]);
        }
      }
    }
  }

  bool setParameter(uint32_t paramId, double normalized) override {
    double v = std::clamp(normalized, 0.0, 1.0);
    std::lock_guard<std::mutex> lock(dspMutex_);
    if (controller_) controller_->setParamNormalized(paramId, v);
    int32 queueIdx = 0;
    IParamValueQueue* q = paramChanges_.addParameterData(paramId, queueIdx);
    if (q) {
      int32 ptIdx = 0;
      q->addPoint(0, v, ptIdx);
    }
    return true;
  }

  std::vector<ParamDescriptor> getParameters() override {
    std::vector<ParamDescriptor> out;
    if (!controller_) return out;
    int32 count = std::min<int32>(controller_->getParameterCount(), 64);
    for (int32 i = 0; i < count; ++i) {
      ParameterInfo info{};
      if (controller_->getParameterInfo(i, info) != kResultOk) continue;
      ParamDescriptor d;
      d.id = info.id;
      d.name = utf16ToUtf8(info.title);
      if (d.name.empty()) d.name = "Param " + std::to_string(info.id);
      d.label = utf16ToUtf8(info.units);
      d.defaultValue = info.defaultNormalizedValue;
      d.value = std::clamp(controller_->getParamNormalized(info.id), 0.0, 1.0);
      d.stepCount = info.stepCount;
      out.push_back(std::move(d));
    }
    return out;
  }

  bool openEditor(int32_t& outW, int32_t& outH, std::string& errOut, uintptr_t parentHwnd = 0) override {
    if (!controller_ || !hasEditor) {
      errOut = "Plugin does not expose a VST3 editor view.";
      return false;
    }
#if defined(_WIN32)
    if (editorThread_.joinable()) {
      if (plugFrame_.hwnd && IsWindow(plugFrame_.hwnd)) {
        attachOwnerHwnd(plugFrame_.hwnd, parentHwnd);
        outW = plugFrame_.width;
        outH = plugFrame_.height;
        bringWindowToFront(plugFrame_.hwnd);
        return true;
      }
      editorStop_.store(true);
      editorThread_.join();
    }
    editorReady_.store(false);
    editorStop_.store(false);
    editorOk_ = false;
    editorThread_ = std::thread([this, parentHwnd]() {
      OleInitialize(nullptr);
      plugView_ = static_cast<IPlugView*>(controller_->createView("editor"));
      if (plugView_ && plugView_->isPlatformTypeSupported("HWND") == kResultOk) {
        ViewRect rect{0, 0, 760, 500};
        plugView_->getSize(&rect);
        plugFrame_.width = std::max(240, rect.right - rect.left);
        plugFrame_.height = std::max(160, rect.bottom - rect.top);

        WNDCLASSEXW wc{};
        wc.cbSize = sizeof(wc);
        wc.lpfnWndProc = DefWindowProcW;
        wc.hInstance = GetModuleHandleW(nullptr);
        wc.lpszClassName = L"HexaVst3HostWindow";
        RegisterClassExW(&wc);

        RECT winRc{0, 0, plugFrame_.width, plugFrame_.height};
        AdjustWindowRect(&winRc, WS_OVERLAPPEDWINDOW, FALSE);
        plugFrame_.hwnd = CreateWindowExW(
          0,
          L"HexaVst3HostWindow",
          L"Hexa VST3 Plugin",
          WS_OVERLAPPEDWINDOW | WS_VISIBLE,
          CW_USEDEFAULT, CW_USEDEFAULT,
          winRc.right - winRc.left, winRc.bottom - winRc.top,
          nullptr, nullptr, GetModuleHandleW(nullptr), nullptr
        );

        if (plugFrame_.hwnd) {
          attachOwnerHwnd(plugFrame_.hwnd, parentHwnd);
          plugView_->setFrame(&plugFrame_);
          if (plugView_->attached(plugFrame_.hwnd, "HWND") == kResultOk) {
            bringWindowToFront(plugFrame_.hwnd);
            editorOk_ = true;
          }
        }
      }
      {
        std::lock_guard<std::mutex> lk(editorCvMutex_);
        editorReady_.store(true);
      }
      editorCv_.notify_all();

      MSG msg;
      while (!editorStop_.load() && plugFrame_.hwnd && IsWindow(plugFrame_.hwnd)) {
        while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
          if (msg.message == WM_QUIT) {
            editorStop_.store(true);
            break;
          }
          TranslateMessage(&msg);
          DispatchMessageW(&msg);
        }
        Sleep(20);
      }

      if (plugView_) {
        plugView_->removed();
        plugView_->setFrame(nullptr);
        plugView_->release();
        plugView_ = nullptr;
      }
      if (plugFrame_.hwnd) {
        DestroyWindow(plugFrame_.hwnd);
        plugFrame_.hwnd = nullptr;
      }
      OleUninitialize();
    });

    std::unique_lock<std::mutex> lk(editorCvMutex_);
    editorCv_.wait(lk, [this]() { return editorReady_.load(); });
    outW = plugFrame_.width;
    outH = plugFrame_.height;
    if (!editorOk_) {
      errOut = "Failed to attach VST3 editor view on Win32 HWND.";
      return false;
    }
    return true;
#else
    (void)parentHwnd;
    outW = 0;
    outH = 0;
    errOut = "Native VST3 HWND editor hosting is available on Windows desktop builds.";
    return false;
#endif
  }

  void closeEditor() override {
#if defined(_WIN32)
    editorStop_.store(true);
    if (plugFrame_.hwnd) PostMessageW(plugFrame_.hwnd, WM_CLOSE, 0, 0);
    if (editorThread_.joinable()) editorThread_.join();
#endif
  }

  std::string getStateBase64() override {
    if (!component_) return "";
    std::lock_guard<std::mutex> lock(dspMutex_);
    MemoryBStream* compStream = new MemoryBStream();
    std::vector<uint8_t> compBytes;
    if (component_->getState(compStream) == kResultOk && !compStream->bytes().empty()) {
      compBytes = compStream->bytes();
    }
    compStream->release();

    std::vector<uint8_t> ctrlBytes;
    if (controller_) {
      MemoryBStream* ctrlStream = new MemoryBStream();
      if (controller_->getState(ctrlStream) == kResultOk && !ctrlStream->bytes().empty()) {
        ctrlBytes = ctrlStream->bytes();
      }
      ctrlStream->release();
    }

    if (compBytes.empty() && ctrlBytes.empty()) return "";

    if (!ctrlBytes.empty()) {
      uint32_t compLen = static_cast<uint32_t>(compBytes.size());
      std::vector<uint8_t> full;
      full.resize(4u + compBytes.size() + ctrlBytes.size());
      std::memcpy(full.data(), &compLen, 4);
      if (!compBytes.empty()) {
        std::memcpy(full.data() + 4, compBytes.data(), compBytes.size());
      }
      std::memcpy(full.data() + 4 + compBytes.size(), ctrlBytes.data(), ctrlBytes.size());
      std::fprintf(stderr, "[hexa-vst-bridge] SAVE VST3 full state name=%s compBytes=%zu ctrlBytes=%zu\n",
                   name.c_str(), compBytes.size(), ctrlBytes.size());
      return "VST3FULL:" + base64Encode(full.data(), full.size());
    }

    std::fprintf(stderr, "[hexa-vst-bridge] SAVE VST3 comp state name=%s bytes=%zu\n",
                 name.c_str(), compBytes.size());
    return "VST3COMP:" + base64Encode(compBytes.data(), compBytes.size());
  }

  bool setStateBase64(const std::string& state) override {
    if (!component_ || state.empty()) return false;
    std::lock_guard<std::mutex> lock(dspMutex_);
    std::vector<uint8_t> compBytes;
    std::vector<uint8_t> ctrlBytes;

    if (state.rfind("VST3FULL:", 0) == 0) {
      auto raw = base64Decode(state.substr(9));
      if (raw.size() < 4) return false;
      uint32_t compLen = 0;
      std::memcpy(&compLen, raw.data(), 4);
      if (4u + static_cast<size_t>(compLen) > raw.size()) return false;
      compBytes.assign(raw.begin() + 4, raw.begin() + 4 + compLen);
      ctrlBytes.assign(raw.begin() + 4 + compLen, raw.end());
    } else if (state.rfind("VST3COMP:", 0) == 0) {
      compBytes = base64Decode(state.substr(9));
    } else {
      return false;
    }

    if (compBytes.empty() && ctrlBytes.empty()) return false;

    if (processor_) processor_->setProcessing(0);
    component_->setActive(0);

    bool ok = true;
    if (!compBytes.empty()) {
      MemoryBStream* compStream = new MemoryBStream(compBytes);
      ok = (component_->setState(compStream) == kResultOk);
      if (controller_) {
        compStream->seek(0, 0, nullptr);
        controller_->setComponentState(compStream);
      }
      compStream->release();
    }
    if (controller_ && !ctrlBytes.empty()) {
      MemoryBStream* ctrlStream = new MemoryBStream(ctrlBytes);
      controller_->setState(ctrlStream);
      ctrlStream->release();
    }

    component_->setActive(1);
    if (processor_) {
      processor_->setProcessing(1);
      latencySamples = static_cast<int32_t>(processor_->getLatencySamples());
    }
    std::fprintf(stderr, "[hexa-vst-bridge] RESTORE VST3 name=%s ok=%d compBytes=%zu ctrlBytes=%zu pdc=%d\n",
                 name.c_str(), ok ? 1 : 0, compBytes.size(), ctrlBytes.size(), latencySamples);
    return ok;
  }

private:
  DynamicLib lib_;
  IPluginFactory* factory_ = nullptr;
  IComponent* component_ = nullptr;
  IAudioProcessor* processor_ = nullptr;
  IEditController* controller_ = nullptr;
  bool separateController_ = false;
  int32_t negotiatedInCh_ = 2;
  int32_t negotiatedOutCh_ = 2;
  HostApplication hostApp_;
  HostParameterChanges paramChanges_;
  HostEventList eventList_;
  HostPlugFrame plugFrame_;
  std::mutex dspMutex_;
  std::vector<std::vector<float>> inBufs_;
  std::vector<std::vector<float>> outBufs_;
  std::vector<float*> inPtrs_;
  std::vector<float*> outPtrs_;

#if defined(_WIN32)
  IPlugView* plugView_ = nullptr;
  std::thread editorThread_;
  std::atomic<bool> editorReady_{false};
  std::atomic<bool> editorStop_{false};
  bool editorOk_ = false;
  std::mutex editorCvMutex_;
  std::condition_variable editorCv_;
#endif
};

// ============================================================================
// macOS AudioUnit (.component) Instance
// ============================================================================
#if defined(__APPLE__)
class AuPluginInstance final : public PluginInstance {
public:
  AuPluginInstance() { format = "AU"; }
  ~AuPluginInstance() override { unload(); }

  bool load(const std::string& path, double sr, int32_t bs, std::string& errOut) override {
    filePath = path;
    sampleRate = sr > 1000.0 ? sr : 48000.0;
    maxBlockSize = std::max<int32_t>(64, bs);
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(
      kCFAllocatorDefault, reinterpret_cast<const UInt8*>(path.c_str()), static_cast<CFIndex>(path.size()), true);
    if (!url) {
      errOut = "Invalid .component path";
      return false;
    }
    CFBundleRef bundle = CFBundleCreate(kCFAllocatorDefault, url);
    CFRelease(url);
    if (!bundle) {
      errOut = "Could not load AU CFBundle";
      return false;
    }
    // Search registered AudioComponents matching bundle name
    AudioComponentDescription desc{};
    AudioComponent comp = AudioComponentFindNext(nullptr, &desc);
    AudioComponent matched = nullptr;
    std::string targetStem = fs::path(path).stem().string();
    while (comp) {
      CFStringRef compName = nullptr;
      if (AudioComponentCopyName(comp, &compName) == noErr && compName) {
        char buf[256]{};
        CFStringGetCString(compName, buf, sizeof(buf), kCFStringEncodingUTF8);
        CFRelease(compName);
        if (std::string(buf).find(targetStem) != std::string::npos) {
          matched = comp;
          name = buf;
          AudioComponentDescription foundDesc{};
          AudioComponentGetDescription(comp, &foundDesc);
          isInstrument = (foundDesc.componentType == kAudioUnitType_MusicDevice);
          break;
        }
      }
      comp = AudioComponentFindNext(comp, &desc);
    }
    CFRelease(bundle);
    if (!matched) {
      errOut = "AudioUnit component not registered with macOS AudioComponentManager: " + targetStem;
      return false;
    }
    if (AudioComponentInstanceNew(matched, &au_) != noErr || !au_) {
      errOut = "AudioComponentInstanceNew failed";
      return false;
    }
    AudioStreamBasicDescription asbd{};
    asbd.mSampleRate = sampleRate;
    asbd.mFormatID = kAudioFormatLinearPCM;
    asbd.mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked | kAudioFormatFlagIsNonInterleaved;
    asbd.mFramesPerPacket = 1;
    asbd.mChannelsPerFrame = 2;
    asbd.mBitsPerChannel = 32;
    asbd.mBytesPerFrame = 4;
    asbd.mBytesPerPacket = 4;
    AudioUnitSetProperty(au_, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 0, &asbd, sizeof(asbd));
    AudioUnitSetProperty(au_, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Output, 0, &asbd, sizeof(asbd));
    UInt32 maxFrames = static_cast<UInt32>(maxBlockSize);
    AudioUnitSetProperty(au_, kAudioUnitProperty_MaximumFramesPerSlice, kAudioUnitScope_Global, 0, &maxFrames, sizeof(maxFrames));
    AudioUnitInitialize(au_);
    vendor = "Apple AudioUnit";
    return true;
  }

  void unload() override {
    if (au_) {
      AudioUnitUninitialize(au_);
      AudioComponentInstanceDispose(au_);
      au_ = nullptr;
    }
  }

  void process(
    uint32_t numFrames, const float* inL, const float* inR, float* outL, float* outR,
    const std::vector<MidiEventItem>& midi, double samplePos, double, bool
  ) override {
    if (!au_) {
      std::fill_n(outL, numFrames, 0.0f);
      std::fill_n(outR, numFrames, 0.0f);
      return;
    }
    auto queued = takePendingMidi();
    for (const auto& ev : queued) MusicDeviceMIDIEvent(au_, ev.status, ev.data1, ev.data2, ev.deltaFrames);
    for (const auto& ev : midi) MusicDeviceMIDIEvent(au_, ev.status, ev.data1, ev.data2, ev.deltaFrames);
    (void)inL; (void)inR;
    AudioBufferList* abl = reinterpret_cast<AudioBufferList*>(std::malloc(sizeof(AudioBufferList) + sizeof(AudioBuffer)));
    abl->mNumberBuffers = 2;
    abl->mBuffers[0].mNumberChannels = 1;
    abl->mBuffers[0].mDataByteSize = numFrames * sizeof(float);
    abl->mBuffers[0].mData = outL;
    abl->mBuffers[1].mNumberChannels = 1;
    abl->mBuffers[1].mDataByteSize = numFrames * sizeof(float);
    abl->mBuffers[1].mData = outR;
    AudioUnitRenderActionFlags flags = 0;
    AudioTimeStamp ts{};
    ts.mSampleTime = samplePos;
    ts.mFlags = kAudioTimeStampSampleTimeValid;
    AudioUnitRender(au_, &flags, &ts, 0, numFrames, abl);
    std::free(abl);
  }

  bool setParameter(uint32_t paramId, double normalized) override {
    if (!au_) return false;
    return AudioUnitSetParameter(au_, paramId, kAudioUnitScope_Global, 0, static_cast<AudioUnitParameterValue>(normalized), 0) == noErr;
  }

  std::vector<ParamDescriptor> getParameters() override { return {}; }
  bool openEditor(int32_t& outW, int32_t& outH, std::string& errOut, uintptr_t = 0) override {
    outW = 0; outH = 0;
    errOut = "AU native Cocoa view opening uses inline parameter controls.";
    return false;
  }
  void closeEditor() override {}
  std::string getStateBase64() override { return ""; }
  bool setStateBase64(const std::string&) override { return false; }

private:
  AudioComponentInstance au_ = nullptr;
};
#endif

// ============================================================================
// Host Registry & Framed Binary Server
// ============================================================================
class HostEngine {
public:
  std::unique_ptr<PluginInstance> loadPlugin(
    const std::string& path,
    const std::string& requestedFormat,
    double sampleRate,
    int32_t blockSize,
    uint32_t& outId,
    std::string& errOut
  ) {
    if (path == "__hexa_selftest_synth__" || path == "__hexa_selftest_fx__") {
      auto inst = std::make_unique<SyntheticPluginInstance>(path == "__hexa_selftest_synth__");
      if (!inst->load(path, sampleRate, blockSize, errOut)) return nullptr;
      inst->instanceId = nextId_++;
      outId = inst->instanceId;
      return inst;
    }

    std::string lowerPath = path;
    std::transform(lowerPath.begin(), lowerPath.end(), lowerPath.begin(), ::tolower);
    std::string fmt = requestedFormat;
    if (fmt.empty() || fmt == "AUTO") {
      if (lowerPath.size() >= 5 && lowerPath.substr(lowerPath.size() - 5) == ".vst3") fmt = "VST3";
      else if (lowerPath.size() >= 10 && lowerPath.substr(lowerPath.size() - 10) == ".component") fmt = "AU";
      else fmt = "VST2";
    }

    std::unique_ptr<PluginInstance> inst;
    if (fmt == "VST3") {
      inst = std::make_unique<Vst3PluginInstance>();
    } else if (fmt == "AU") {
#if defined(__APPLE__)
      inst = std::make_unique<AuPluginInstance>();
#else
      errOut = "AudioUnit (.component) plugins require macOS.";
      return nullptr;
#endif
    } else {
      inst = std::make_unique<Vst2PluginInstance>();
    }

    if (!inst->load(path, sampleRate, blockSize, errOut)) {
      return nullptr;
    }
    inst->instanceId = nextId_++;
    outId = inst->instanceId;
    return inst;
  }

  uint32_t registerInstance(std::unique_ptr<PluginInstance> inst) {
    std::lock_guard<std::mutex> lk(mu_);
    uint32_t id = inst->instanceId;
    instances_[id] = std::move(inst);
    return id;
  }

  PluginInstance* find(uint32_t id) {
    std::lock_guard<std::mutex> lk(mu_);
    auto it = instances_.find(id);
    return it == instances_.end() ? nullptr : it->second.get();
  }

  bool remove(uint32_t id) {
    std::lock_guard<std::mutex> lk(mu_);
    auto it = instances_.find(id);
    if (it == instances_.end()) return false;
    it->second->unload();
    instances_.erase(it);
    return true;
  }

  void clearAll() {
    std::lock_guard<std::mutex> lk(mu_);
    for (auto& kv : instances_) {
      kv.second->unload();
    }
    instances_.clear();
  }

private:
  std::mutex mu_;
  std::map<uint32_t, std::unique_ptr<PluginInstance>> instances_;
  uint32_t nextId_ = 1;
};

static std::string serializeParamsJson(const std::vector<ParamDescriptor>& params) {
  std::ostringstream ss;
  ss << "[";
  for (size_t i = 0; i < params.size(); ++i) {
    if (i > 0) ss << ",";
    ss << "{\"id\":" << params[i].id
       << ",\"name\":\"" << jsonEscape(params[i].name) << "\""
       << ",\"label\":\"" << jsonEscape(params[i].label) << "\""
       << ",\"value\":" << params[i].value
       << ",\"defaultValue\":" << params[i].defaultValue
       << ",\"stepCount\":" << params[i].stepCount << "}";
  }
  ss << "]";
  return ss.str();
}

static bool readExact(FILE* fp, void* dst, size_t len) {
  uint8_t* ptr = static_cast<uint8_t*>(dst);
  size_t total = 0;
#if defined(_WIN32)
  if (fp == stdin) {
    HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
    if (hIn && hIn != INVALID_HANDLE_VALUE) {
      while (total < len) {
        DWORD chunk = static_cast<DWORD>(std::min<size_t>(len - total, 1u << 20));
        DWORD readBytes = 0;
        if (!ReadFile(hIn, ptr + total, chunk, &readBytes, nullptr) || readBytes == 0) {
          return false;
        }
        total += readBytes;
      }
      return true;
    }
  }
#endif
  while (total < len) {
    size_t r = std::fread(ptr + total, 1, len - total, fp);
    if (r == 0) return false;
    total += r;
  }
  return true;
}

static bool writeAll(FILE* fp, const void* src, size_t len) {
  const uint8_t* ptr = static_cast<const uint8_t*>(src);
  size_t total = 0;
#if defined(_WIN32)
  if (fp == stdout) {
    HANDLE hOut = GetStdHandle(STD_OUTPUT_HANDLE);
    if (hOut && hOut != INVALID_HANDLE_VALUE) {
      while (total < len) {
        DWORD chunk = static_cast<DWORD>(std::min<size_t>(len - total, 1u << 20));
        DWORD written = 0;
        if (!WriteFile(hOut, ptr + total, chunk, &written, nullptr) || written == 0) {
          return false;
        }
        total += written;
      }
      return true;
    }
  }
#endif
  if (len > 0 && std::fwrite(ptr, 1, len, fp) != len) return false;
  std::fflush(fp);
  return true;
}

static bool writePacket(FILE* fp, uint16_t msgType, uint16_t flags, uint32_t reqId, uint32_t instanceId, const void* payload, uint32_t payloadLen) {
  PacketHeader hdr{};
  hdr.magic = kWireMagic;
  hdr.msgType = msgType;
  hdr.flags = flags;
  hdr.reqId = reqId;
  hdr.instanceId = instanceId;
  hdr.payloadLen = payloadLen;
  if (!writeAll(fp, &hdr, sizeof(hdr))) return false;
  if (payloadLen > 0 && payload) {
    if (!writeAll(fp, payload, payloadLen)) return false;
  }
  return true;
}

static int runSelfTest() {
  HostEngine engine;
  uint32_t synthId = 0;
  uint32_t fxId = 0;
  std::string err;

  auto synth = engine.loadPlugin("__hexa_selftest_synth__", "VST3", 48000.0, 256, synthId, err);
  auto fx = engine.loadPlugin("__hexa_selftest_fx__", "VST3", 48000.0, 256, fxId, err);
  if (!synth || !fx) {
    std::fprintf(stderr, "Self-test load failed: %s\n", err.c_str());
    return 1;
  }

  std::vector<float> zero(256, 0.0f);
  std::vector<float> synthL(256, 0.0f), synthR(256, 0.0f);
  std::vector<float> fxL(256, 0.0f), fxR(256, 0.0f);
  std::vector<MidiEventItem> noteOn{{0, 0x90, 69, 100, 0}};
  synth->process(256, zero.data(), zero.data(), synthL.data(), synthR.data(), noteOn, 0.0, 120.0, true);
  fx->process(256, synthL.data(), synthR.data(), fxL.data(), fxR.data(), {}, 0.0, 120.0, true);

  float peak = 0.0f;
  for (float s : fxL) peak = std::max(peak, std::abs(s));
  if (peak < 0.05f) {
    std::fprintf(stderr, "Self-test DSP output too quiet: %f\n", peak);
    return 2;
  }

  std::string saved = fx->getStateBase64();
  fx->setParameter(0, 0.25);
  if (!fx->setStateBase64(saved)) {
    std::fprintf(stderr, "Self-test state restore failed\n");
    return 3;
  }

  std::printf("HEXA_VST_BRIDGE_SELF_TEST_OK peak=%.4f params=%zu\n", peak, synth->getParameters().size());
  return 0;
}

} // namespace hexa_vst

int main(int argc, char** argv) {
  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--self-test") == 0) {
      return hexa_vst::runSelfTest();
    }
  }

#if defined(_WIN32)
  // Opt into Per-Monitor v2 DPI Awareness so native VST2/VST3 editor GUIs render crisply on HiDPI displays
  if (HMODULE user32 = GetModuleHandleW(L"user32.dll")) {
    using SetDpiCtxFn = BOOL(WINAPI*)(HANDLE);
    if (auto setDpiCtx = reinterpret_cast<SetDpiCtxFn>(GetProcAddress(user32, "SetProcessDpiAwarenessContext"))) {
      setDpiCtx(reinterpret_cast<HANDLE>(static_cast<intptr_t>(-4)));
    } else {
      SetProcessDPIAware();
    }
  }
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
  SetPriorityClass(GetCurrentProcess(), HIGH_PRIORITY_CLASS);
  SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
#endif

  hexa_vst::HostEngine engine;
  hexa_vst::PacketHeader hdr{};
  std::vector<uint8_t> payload;
  std::vector<float> scratchInL, scratchInR, scratchOutL, scratchOutR;
  std::vector<uint8_t> outBin;

  while (hexa_vst::readExact(stdin, &hdr, sizeof(hdr))) {
    if (hdr.magic != hexa_vst::kWireMagic || hdr.payloadLen > hexa_vst::kMaxPayloadBytes) {
      std::fprintf(stderr, "[hexa-vst-bridge] Invalid frame header\n");
      break;
    }

    payload.resize(hdr.payloadLen);
    if (hdr.payloadLen > 0 && !hexa_vst::readExact(stdin, payload.data(), hdr.payloadLen)) {
      break;
    }

    std::string reqJson(payload.begin(), payload.end());

    if (hdr.msgType == hexa_vst::kMsgShutdown) {
      engine.clearAll();
      const std::string ok = "{\"ok\":true}";
      hexa_vst::writePacket(stdout, hdr.msgType, 0, hdr.reqId, 0, ok.data(), static_cast<uint32_t>(ok.size()));
      break;
    }

    switch (hdr.msgType) {
      case hexa_vst::kMsgPing: {
#if defined(_WIN32)
        const char* plat = "win32";
#elif defined(__APPLE__)
        const char* plat = "darwin";
#else
        const char* plat = "linux";
#endif
        std::string resp = std::string("{\"ok\":true,\"protocol\":1,\"platform\":\"") + plat +
                           "\",\"capabilities\":[\"vst2\",\"vst3\""
#if defined(__APPLE__)
                           ",\"au\""
#endif
                           "]}";
        hexa_vst::writePacket(stdout, hdr.msgType, 0, hdr.reqId, 0, resp.data(), static_cast<uint32_t>(resp.size()));
        break;
      }

      case hexa_vst::kMsgLoadPlugin: {
        std::string path = hexa_vst::extractJsonString(reqJson, "path");
        std::string fmt = hexa_vst::extractJsonString(reqJson, "format", "AUTO");
        std::string initState = hexa_vst::extractJsonString(reqJson, "stateBase64");
        double sr = hexa_vst::extractJsonNumber(reqJson, "sampleRate", 48000.0);
        int32_t bs = static_cast<int32_t>(hexa_vst::extractJsonNumber(reqJson, "blockSize", 512.0));

        uint32_t id = 0;
        std::string err;
        auto inst = engine.loadPlugin(path, fmt, sr, bs, id, err);
        if (!inst) {
          std::string resp = "{\"ok\":false,\"error\":\"" + hexa_vst::jsonEscape(err) + "\"}";
          hexa_vst::writePacket(stdout, hdr.msgType, 1, hdr.reqId, 0, resp.data(), static_cast<uint32_t>(resp.size()));
        } else {
          bool stateRestored = false;
          if (!initState.empty()) {
            stateRestored = inst->setStateBase64(initState);
          }
          std::string pJson = hexa_vst::serializeParamsJson(inst->getParameters());
          std::ostringstream ss;
          ss << "{\"ok\":true,\"instanceId\":" << id
             << ",\"format\":\"" << hexa_vst::jsonEscape(inst->format) << "\""
             << ",\"name\":\"" << hexa_vst::jsonEscape(inst->name) << "\""
             << ",\"vendor\":\"" << hexa_vst::jsonEscape(inst->vendor) << "\""
             << ",\"isInstrument\":" << (inst->isInstrument ? "true" : "false")
             << ",\"hasEditor\":" << (inst->hasEditor ? "true" : "false")
             << ",\"numInputs\":" << inst->numInputs
             << ",\"numOutputs\":" << inst->numOutputs
             << ",\"latencySamples\":" << inst->latencySamples
             << ",\"stateRestored\":" << (stateRestored ? "true" : "false")
             << ",\"params\":" << pJson << "}";
          engine.registerInstance(std::move(inst));
          std::string resp = ss.str();
          hexa_vst::writePacket(stdout, hdr.msgType, 0, hdr.reqId, id, resp.data(), static_cast<uint32_t>(resp.size()));
        }
        break;
      }

      case hexa_vst::kMsgUnloadPlugin: {
        bool removed = engine.remove(hdr.instanceId);
        std::string resp = removed ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"Instance not found\"}";
        hexa_vst::writePacket(stdout, hdr.msgType, removed ? 0 : 1, hdr.reqId, hdr.instanceId, resp.data(), static_cast<uint32_t>(resp.size()));
        break;
      }

      case hexa_vst::kMsgProcessAudio: {
        auto* inst = engine.find(hdr.instanceId);
        // Binary header: numFrames(u32), midiCount(u32), samplePos(f64), bpm(f64), isPlaying(u8), pad(3B) = 28 bytes
        if (!inst || payload.size() < 28) {
          uint32_t zeroFrames = 0;
          hexa_vst::writePacket(stdout, hdr.msgType, 1, hdr.reqId, hdr.instanceId, &zeroFrames, sizeof(zeroFrames));
          break;
        }
        uint32_t numFrames = 0, midiCount = 0;
        double samplePos = 0.0, bpm = 120.0;
        uint8_t isPlaying = 0;
        std::memcpy(&numFrames, payload.data(), 4);
        std::memcpy(&midiCount, payload.data() + 4, 4);
        std::memcpy(&samplePos, payload.data() + 8, 8);
        std::memcpy(&bpm, payload.data() + 16, 8);
        isPlaying = payload[24];

        numFrames = std::min<uint32_t>(numFrames, 8192);
        midiCount = std::min<uint32_t>(midiCount, 512);
        size_t expectedMin = 28u + static_cast<size_t>(midiCount) * 8u + static_cast<size_t>(numFrames) * 2u * sizeof(float);
        if (payload.size() < expectedMin) {
          uint32_t zeroFrames = 0;
          hexa_vst::writePacket(stdout, hdr.msgType, 1, hdr.reqId, hdr.instanceId, &zeroFrames, sizeof(zeroFrames));
          break;
        }

        std::vector<hexa_vst::MidiEventItem> midi(midiCount);
        size_t offset = 28;
        for (uint32_t i = 0; i < midiCount; ++i) {
          std::memcpy(&midi[i].deltaFrames, payload.data() + offset, 4);
          midi[i].status = payload[offset + 4];
          midi[i].data1 = payload[offset + 5];
          midi[i].data2 = payload[offset + 6];
          midi[i].flags = payload[offset + 7];
          offset += 8;
        }

        scratchInL.resize(numFrames);
        scratchInR.resize(numFrames);
        scratchOutL.resize(numFrames);
        scratchOutR.resize(numFrames);
        std::memcpy(scratchInL.data(), payload.data() + offset, numFrames * sizeof(float));
        offset += numFrames * sizeof(float);
        std::memcpy(scratchInR.data(), payload.data() + offset, numFrames * sizeof(float));

        inst->process(numFrames, scratchInL.data(), scratchInR.data(), scratchOutL.data(), scratchOutR.data(), midi, samplePos, bpm, isPlaying != 0);

        outBin.resize(4u + static_cast<size_t>(numFrames) * 2u * sizeof(float));
        std::memcpy(outBin.data(), &numFrames, 4);
        std::memcpy(outBin.data() + 4, scratchOutL.data(), numFrames * sizeof(float));
        std::memcpy(outBin.data() + 4 + numFrames * sizeof(float), scratchOutR.data(), numFrames * sizeof(float));
        hexa_vst::writePacket(stdout, hdr.msgType, 0, hdr.reqId, hdr.instanceId, outBin.data(), static_cast<uint32_t>(outBin.size()));
        break;
      }

      case hexa_vst::kMsgSendMidi: {
        auto* inst = engine.find(hdr.instanceId);
        if (!inst) {
          const std::string err = "{\"ok\":false,\"error\":\"Instance not found\"}";
          hexa_vst::writePacket(stdout, hdr.msgType, 1, hdr.reqId, hdr.instanceId, err.data(), static_cast<uint32_t>(err.size()));
          break;
        }
        auto events = hexa_vst::extractMidiEvents(reqJson);
        inst->queueMidi(events);
        const std::string ok = "{\"ok\":true}";
        hexa_vst::writePacket(stdout, hdr.msgType, 0, hdr.reqId, hdr.instanceId, ok.data(), static_cast<uint32_t>(ok.size()));
        break;
      }

      case hexa_vst::kMsgSetParam: {
        auto* inst = engine.find(hdr.instanceId);
        uint32_t paramId = static_cast<uint32_t>(std::max(0.0, hexa_vst::extractJsonNumber(reqJson, "paramId", 0.0)));
        double value = hexa_vst::extractJsonNumber(reqJson, "value", 0.0);
        bool ok = inst && inst->setParameter(paramId, value);
        std::string resp = ok ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"Failed to set parameter\"}";
        hexa_vst::writePacket(stdout, hdr.msgType, ok ? 0 : 1, hdr.reqId, hdr.instanceId, resp.data(), static_cast<uint32_t>(resp.size()));
        break;
      }

      case hexa_vst::kMsgGetParams: {
        auto* inst = engine.find(hdr.instanceId);
        if (!inst) {
          const std::string err = "{\"ok\":false,\"params\":[]}";
          hexa_vst::writePacket(stdout, hdr.msgType, 1, hdr.reqId, hdr.instanceId, err.data(), static_cast<uint32_t>(err.size()));
          break;
        }
        std::string resp = "{\"ok\":true,\"params\":" + hexa_vst::serializeParamsJson(inst->getParameters()) + "}";
        hexa_vst::writePacket(stdout, hdr.msgType, 0, hdr.reqId, hdr.instanceId, resp.data(), static_cast<uint32_t>(resp.size()));
        break;
      }

      case hexa_vst::kMsgOpenEditor: {
        auto* inst = engine.find(hdr.instanceId);
        int32_t w = 0, h = 0;
        std::string err;
        uintptr_t parentHwnd = 0;
        std::string hwndStr = hexa_vst::extractJsonString(reqJson, "parentHwnd");
        if (!hwndStr.empty()) {
          parentHwnd = static_cast<uintptr_t>(std::strtoull(hwndStr.c_str(), nullptr, 16));
        }
        bool ok = inst && inst->openEditor(w, h, err, parentHwnd);
        std::ostringstream ss;
        ss << "{\"ok\":" << (ok ? "true" : "false") << ",\"width\":" << w << ",\"height\":" << h
           << ",\"error\":\"" << hexa_vst::jsonEscape(err) << "\"}";
        std::string resp = ss.str();
        hexa_vst::writePacket(stdout, hdr.msgType, ok ? 0 : 1, hdr.reqId, hdr.instanceId, resp.data(), static_cast<uint32_t>(resp.size()));
        break;
      }

      case hexa_vst::kMsgCloseEditor: {
        auto* inst = engine.find(hdr.instanceId);
        if (inst) inst->closeEditor();
        const std::string ok = "{\"ok\":true}";
        hexa_vst::writePacket(stdout, hdr.msgType, 0, hdr.reqId, hdr.instanceId, ok.data(), static_cast<uint32_t>(ok.size()));
        break;
      }

      case hexa_vst::kMsgGetState: {
        auto* inst = engine.find(hdr.instanceId);
        std::string state = inst ? inst->getStateBase64() : "";
        std::ostringstream ss;
        ss << "{\"ok\":" << (inst ? "true" : "false")
           << ",\"byteLength\":" << state.size()
           << ",\"stateBase64\":\"" << hexa_vst::jsonEscape(state) << "\"}";
        std::string resp = ss.str();
        hexa_vst::writePacket(stdout, hdr.msgType, inst ? 0 : 1, hdr.reqId, hdr.instanceId, resp.data(), static_cast<uint32_t>(resp.size()));
        break;
      }

      case hexa_vst::kMsgSetState: {
        auto* inst = engine.find(hdr.instanceId);
        std::string state = hexa_vst::extractJsonString(reqJson, "stateBase64");
        bool ok = inst && inst->setStateBase64(state);
        std::ostringstream ss;
        ss << "{\"ok\":" << (ok ? "true" : "false")
           << ",\"latencySamples\":" << (inst ? inst->latencySamples : 0) << "}";
        std::string resp = ss.str();
        hexa_vst::writePacket(stdout, hdr.msgType, ok ? 0 : 1, hdr.reqId, hdr.instanceId, resp.data(), static_cast<uint32_t>(resp.size()));
        break;
      }

      default: {
        const std::string resp = "{\"ok\":false,\"error\":\"Unknown command\"}";
        hexa_vst::writePacket(stdout, hdr.msgType, 1, hdr.reqId, hdr.instanceId, resp.data(), static_cast<uint32_t>(resp.size()));
        break;
      }
    }
  }

  engine.clearAll();
  return 0;
}
