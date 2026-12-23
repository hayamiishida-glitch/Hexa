#pragma once

#include <cstdint>
#include <cstring>

#if defined(_WIN32)
  #define VST2_CALL __cdecl
  #define VST3_CALL __stdcall
#else
  #define VST2_CALL
  #define VST3_CALL
#endif

namespace hexa_vst {

// ============================================================================
// VST2 Clean-Room Binary ABI (64-bit / 32-bit compatible layout)
// ============================================================================

constexpr int32_t kVstMagic = 0x56737450; // 'VstP'

enum VstAEffectFlags : int32_t {
  kEffFlagsHasEditor     = 1 << 0,
  kEffFlagsCanReplacing  = 1 << 4,
  kEffFlagsProgramChunks = 1 << 5,
  kEffFlagsIsSynth       = 1 << 8,
};

enum Vst2Opcodes : int32_t {
  kEffOpen            = 0,
  kEffClose           = 1,
  kEffSetProgram      = 2,
  kEffGetProgram      = 3,
  kEffGetProgramName  = 5,
  kEffGetParamLabel   = 6,
  kEffGetParamDisplay = 7,
  kEffGetParamName    = 8,
  kEffSetSampleRate   = 10,
  kEffSetBlockSize    = 11,
  kEffMainsChanged    = 12,
  kEffEditGetRect     = 13,
  kEffEditOpen        = 14,
  kEffEditClose       = 15,
  kEffEditIdle        = 19,
  kEffGetChunk        = 23,
  kEffSetChunk        = 24,
  kEffProcessEvents   = 25,
  kEffGetEffectName   = 45,
  kEffGetVendorString = 47,
  kEffGetProductString= 48,
  kEffCanDo           = 51,
  kEffStartProcess    = 71,
  kEffStopProcess     = 72,
};

enum Vst2HostOpcodes : int32_t {
  kAudioMasterAutomate            = 0,
  kAudioMasterVersion             = 1,
  kAudioMasterCurrentId           = 2,
  kAudioMasterIdle                = 3,
  kAudioMasterGetTime             = 7,
  kAudioMasterProcessEvents       = 8,
  kAudioMasterIOChanged           = 13,
  kAudioMasterSizeWindow          = 15,
  kAudioMasterGetSampleRate       = 16,
  kAudioMasterGetBlockSize        = 17,
  kAudioMasterGetInputLatency     = 18,
  kAudioMasterGetOutputLatency    = 19,
  kAudioMasterGetCurrentProcessLevel = 23,
  kAudioMasterGetAutomationState  = 24,
  kAudioMasterGetVendorString     = 32,
  kAudioMasterGetProductString    = 33,
  kAudioMasterGetVendorVersion    = 34,
  kAudioMasterCanDo               = 37,
  kAudioMasterGetLanguage         = 38,
};

#pragma pack(push, 8)
struct AEffect;

using AudioMasterCallback = intptr_t(VST2_CALL*)(
  AEffect* effect, int32_t opcode, int32_t index, intptr_t value, void* ptr, float opt);
using AEffectDispatcherProc = intptr_t(VST2_CALL*)(
  AEffect* effect, int32_t opcode, int32_t index, intptr_t value, void* ptr, float opt);
using AEffectProcessProc = void(VST2_CALL*)(
  AEffect* effect, float** inputs, float** outputs, int32_t sampleFrames);
using AEffectProcessDoubleProc = void(VST2_CALL*)(
  AEffect* effect, double** inputs, double** outputs, int32_t sampleFrames);
using AEffectSetParamProc = void(VST2_CALL*)(AEffect* effect, int32_t index, float parameter);
using AEffectGetParamProc = float(VST2_CALL*)(AEffect* effect, int32_t index);

struct AEffect {
  int32_t magic;
  AEffectDispatcherProc dispatcher;
  AEffectProcessProc process;
  AEffectSetParamProc setParameter;
  AEffectGetParamProc getParameter;
  int32_t numPrograms;
  int32_t numParams;
  int32_t numInputs;
  int32_t numOutputs;
  int32_t flags;
  intptr_t resvd1;
  intptr_t resvd2;
  int32_t initialDelay;
  int32_t realQualities;
  int32_t offQualities;
  float ioRatio;
  void* object;
  void* user;
  int32_t uniqueID;
  int32_t version;
  AEffectProcessProc processReplacing;
  AEffectProcessDoubleProc processDoubleReplacing;
  char future[56];
};

struct VstRect {
  int16_t top;
  int16_t left;
  int16_t bottom;
  int16_t right;
};

struct VstTimeInfo {
  double samplePos;
  double sampleRate;
  double nanoSeconds;
  double ppqPos;
  double tempo;
  double barStartPos;
  double cycleStartPos;
  double cycleEndPos;
  int32_t timeSigNumerator;
  int32_t timeSigDenominator;
  int32_t smpteOffset;
  int32_t smpteFrameRate;
  int32_t samplesToNextClock;
  int32_t flags;
};

constexpr int32_t kVstMidiType = 1;

struct VstEvent {
  int32_t type;
  int32_t byteSize;
  int32_t deltaFrames;
  int32_t flags;
  char data[16];
};

struct VstMidiEvent {
  int32_t type;
  int32_t byteSize;
  int32_t deltaFrames;
  int32_t flags;
  int32_t noteLength;
  int32_t noteOffset;
  char midiData[4];
  char detune;
  char noteOffVelocity;
  char reserved1;
  char reserved2;
};

struct VstEvents {
  int32_t numEvents;
  intptr_t reserved;
  VstEvent* events[256];
};
#pragma pack(pop)

using Vst2EntryProc = AEffect*(VST2_CALL*)(AudioMasterCallback audioMaster);

// ============================================================================
// VST3 Clean-Room COM ABI (Windows COM-compatible & POSIX big-endian TUIDs)
// ============================================================================

using TUID = char[16];
using tresult = int32_t;
using uint32 = uint32_t;
using int32 = int32_t;
using int64 = int64_t;
using ParamID = uint32_t;
using ParamValue = double;
using SpeakerArrangement = uint64_t;

constexpr tresult kResultOk = 0;
constexpr tresult kResultFalse = 1;
constexpr tresult kNoInterface = static_cast<int32_t>(0x80004002);
constexpr tresult kNotImplemented = static_cast<int32_t>(0x80004001);

constexpr SpeakerArrangement kSpeakerStereo = 0x3ULL;

#if defined(_WIN32)
  #define HEXA_INLINE_UID(l1, l2, l3, l4) { \
    static_cast<char>((l1 & 0x000000FF)      ), static_cast<char>((l1 & 0x0000FF00) >>  8), \
    static_cast<char>((l1 & 0x00FF0000) >> 16), static_cast<char>((l1 & 0xFF000000) >> 24), \
    static_cast<char>((l2 & 0x00FF0000) >> 16), static_cast<char>((l2 & 0xFF000000) >> 24), \
    static_cast<char>((l2 & 0x000000FF)      ), static_cast<char>((l2 & 0x0000FF00) >>  8), \
    static_cast<char>((l3 & 0xFF000000) >> 24), static_cast<char>((l3 & 0x00FF0000) >> 16), \
    static_cast<char>((l3 & 0x0000FF00) >>  8), static_cast<char>((l3 & 0x000000FF)      ), \
    static_cast<char>((l4 & 0xFF000000) >> 24), static_cast<char>((l4 & 0x00FF0000) >> 16), \
    static_cast<char>((l4 & 0x0000FF00) >>  8), static_cast<char>((l4 & 0x000000FF)      )  \
  }
#else
  #define HEXA_INLINE_UID(l1, l2, l3, l4) { \
    static_cast<char>((l1 & 0xFF000000) >> 24), static_cast<char>((l1 & 0x00FF0000) >> 16), \
    static_cast<char>((l1 & 0x0000FF00) >>  8), static_cast<char>((l1 & 0x000000FF)      ), \
    static_cast<char>((l2 & 0xFF000000) >> 24), static_cast<char>((l2 & 0x00FF0000) >> 16), \
    static_cast<char>((l2 & 0x0000FF00) >>  8), static_cast<char>((l2 & 0x000000FF)      ), \
    static_cast<char>((l3 & 0xFF000000) >> 24), static_cast<char>((l3 & 0x00FF0000) >> 16), \
    static_cast<char>((l3 & 0x0000FF00) >>  8), static_cast<char>((l3 & 0x000000FF)      ), \
    static_cast<char>((l4 & 0xFF000000) >> 24), static_cast<char>((l4 & 0x00FF0000) >> 16), \
    static_cast<char>((l4 & 0x0000FF00) >>  8), static_cast<char>((l4 & 0x000000FF)      )  \
  }
#endif

inline bool uidEqual(const TUID a, const TUID b) {
  return std::memcmp(a, b, 16) == 0;
}

static constexpr TUID kIID_FUnknown         = HEXA_INLINE_UID(0x00000000, 0x00000000, 0xC0000000, 0x00000046);
static constexpr TUID kIID_IPluginFactory   = HEXA_INLINE_UID(0x7A4D811C, 0x52114A1F, 0xAED9D2EE, 0x0B43BF9F);
static constexpr TUID kIID_IPluginFactory2  = HEXA_INLINE_UID(0x0007B650, 0xF24B4C0B, 0xA464EDB9, 0xF00B2ABB);
static constexpr TUID kIID_IPluginBase      = HEXA_INLINE_UID(0x22888DDB, 0x156E45AE, 0x8358B348, 0x08190625);
static constexpr TUID kIID_IComponent       = HEXA_INLINE_UID(0xE831FF31, 0xF2D54301, 0x928EBBEE, 0x25697802);
static constexpr TUID kIID_IAudioProcessor  = HEXA_INLINE_UID(0x42043F99, 0xB7DA453C, 0xA569E79D, 0x9AAEC33D);
static constexpr TUID kIID_IEditController  = HEXA_INLINE_UID(0xDCD7BBE3, 0x7742448D, 0xA874AACC, 0x979C759E);
static constexpr TUID kIID_IConnectionPoint = HEXA_INLINE_UID(0x70A4156F, 0x6E6E4026, 0x989148BF, 0xAA60D8D1);
static constexpr TUID kIID_IHostApplication = HEXA_INLINE_UID(0x58E595CC, 0xDB2D4969, 0x8B6AAF8C, 0x36A664E5);
static constexpr TUID kIID_IPlugView        = HEXA_INLINE_UID(0x5BC32507, 0xD06049EA, 0xA6151B52, 0x2B755B29);
static constexpr TUID kIID_IPlugFrame       = HEXA_INLINE_UID(0x367FAF01, 0xAFA94693, 0x8D4DA2A0, 0xED0882A3);
static constexpr TUID kIID_IBStream         = HEXA_INLINE_UID(0xC3BF6EA2, 0x30994752, 0x9B6BF990, 0x1EE33E9B);
static constexpr TUID kIID_IParameterChanges= HEXA_INLINE_UID(0xA4779663, 0x0BB64A56, 0xB44384A8, 0x466FEB9D);
static constexpr TUID kIID_IParamValueQueue = HEXA_INLINE_UID(0x01263A18, 0xED074F6F, 0x98C9D356, 0x4686F9BA);
static constexpr TUID kIID_IEventList       = HEXA_INLINE_UID(0x3A2C4214, 0x346349FE, 0xB2C4F397, 0xB9695A44);

struct FUnknown {
  virtual tresult VST3_CALL queryInterface(const TUID _iid, void** obj) = 0;
  virtual uint32 VST3_CALL addRef() = 0;
  virtual uint32 VST3_CALL release() = 0;
};

struct PFactoryInfo {
  enum { kURLSize = 256, kEmailSize = 128, kNameSize = 64 };
  char vendor[kNameSize];
  char url[kURLSize];
  char email[kEmailSize];
  int32 flags;
};

struct PClassInfo {
  enum { kCategorySize = 32, kNameSize = 64 };
  TUID cid;
  int32 cardinality;
  char category[kCategorySize];
  char name[kNameSize];
};

struct PClassInfo2 {
  TUID cid;
  int32 cardinality;
  char category[32];
  char name[64];
  uint32 classFlags;
  char subCategories[128];
  char vendor[64];
  char version[64];
  char sdkVersion[64];
};

struct IPluginFactory : public FUnknown {
  virtual tresult VST3_CALL getFactoryInfo(PFactoryInfo* info) = 0;
  virtual int32 VST3_CALL countClasses() = 0;
  virtual tresult VST3_CALL getClassInfo(int32 index, PClassInfo* info) = 0;
  virtual tresult VST3_CALL createInstance(const TUID cid, const TUID _iid, void** obj) = 0;
};

struct IPluginFactory2 : public IPluginFactory {
  virtual tresult VST3_CALL getClassInfo2(int32 index, PClassInfo2* info) = 0;
};

struct IPluginBase : public FUnknown {
  virtual tresult VST3_CALL initialize(FUnknown* context) = 0;
  virtual tresult VST3_CALL terminate() = 0;
};

struct IBStream : public FUnknown {
  virtual tresult VST3_CALL read(void* buffer, int32 numBytes, int32* numBytesRead = nullptr) = 0;
  virtual tresult VST3_CALL write(void* buffer, int32 numBytes, int32* numBytesWritten = nullptr) = 0;
  virtual tresult VST3_CALL seek(int64 pos, int32 mode, int64* result = nullptr) = 0;
  virtual tresult VST3_CALL tell(int64* pos) = 0;
};

using String128 = char16_t[128];

struct BusInfo {
  int32 mediaType; // 0 = Audio, 1 = Event
  int32 direction; // 0 = Input, 1 = Output
  int32 channelCount;
  String128 name;
  int32 busType;   // 0 = Main, 1 = Aux
  uint32 flags;
};

struct RoutingInfo;

struct IComponent : public IPluginBase {
  virtual tresult VST3_CALL getControllerClassId(TUID classId) = 0;
  virtual tresult VST3_CALL setIoMode(int32 mode) = 0;
  virtual int32 VST3_CALL getBusCount(int32 type, int32 dir) = 0;
  virtual tresult VST3_CALL getBusInfo(int32 type, int32 dir, int32 index, BusInfo& bus) = 0;
  virtual tresult VST3_CALL getRoutingInfo(RoutingInfo& inInfo, RoutingInfo& outInfo) = 0;
  virtual tresult VST3_CALL activateBus(int32 type, int32 dir, int32 index, uint8_t state) = 0;
  virtual tresult VST3_CALL setActive(uint8_t state) = 0;
  virtual tresult VST3_CALL setState(IBStream* state) = 0;
  virtual tresult VST3_CALL getState(IBStream* state) = 0;
};

struct ProcessSetup {
  int32 processMode;       // 0 = kRealtime, 1 = kPrefetch, 2 = kOffline
  int32 symbolicSampleSize;// 0 = kSample32, 1 = kSample64
  int32 maxSamplesPerBlock;
  double sampleRate;
};

struct AudioBusBuffers {
  int32 numChannels;
  uint64_t silenceFlags;
  union {
    float** channelBuffers32;
    double** channelBuffers64;
  };
};

struct IParamValueQueue : public FUnknown {
  virtual ParamID VST3_CALL getParameterId() = 0;
  virtual int32 VST3_CALL getPointCount() = 0;
  virtual tresult VST3_CALL getPoint(int32 index, int32& sampleOffset, ParamValue& value) = 0;
  virtual tresult VST3_CALL addPoint(int32 sampleOffset, ParamValue value, int32& index) = 0;
};

struct IParameterChanges : public FUnknown {
  virtual int32 VST3_CALL getParameterCount() = 0;
  virtual IParamValueQueue* VST3_CALL getParameterData(int32 index) = 0;
  virtual IParamValueQueue* VST3_CALL addParameterData(const ParamID& id, int32& index) = 0;
};

struct Vst3Event {
  int32 busIndex;
  int32 sampleOffset;
  double ppqPosition;
  uint16_t flags;
  uint16_t type; // 0 = NoteOn, 1 = NoteOff, 3 = PolyPressure
  union {
    struct { int16_t channel; int16_t pitch; float tuning; float velocity; int32 noteId; } noteOn;
    struct { int16_t channel; int16_t pitch; float velocity; int32 noteId; float tuning; } noteOff;
    struct { int16_t channel; int16_t pitch; float pressure; int32 noteId; } polyPressure;
  };
};

struct IEventList : public FUnknown {
  virtual int32 VST3_CALL getEventCount() = 0;
  virtual tresult VST3_CALL getEvent(int32 index, Vst3Event& e) = 0;
  virtual tresult VST3_CALL addEvent(Vst3Event& e) = 0;
};

struct ProcessContext {
  uint32 state;
  double sampleRate;
  int64 projectTimeSamples;
  int64 systemTime;
  int64 continousTimeSamples;
  double projectTimeMusic;
  double barPositionMusic;
  double cycleStartMusic;
  double cycleEndMusic;
  double tempo;
  int32 timeSigNumerator;
  int32 timeSigDenominator;
  int64 chord;
  int32 smpteOffsetSubframes;
  int32 frameRate;
  int32 samplesToNextClock;
};

struct ProcessData {
  int32 processMode;
  int32 symbolicSampleSize;
  int32 numSamples;
  int32 numInputs;
  int32 numOutputs;
  AudioBusBuffers* inputs;
  AudioBusBuffers* outputs;
  IParameterChanges* inputParameterChanges;
  IParameterChanges* outputParameterChanges;
  IEventList* inputEvents;
  IEventList* outputEvents;
  ProcessContext* processContext;
};

struct IAudioProcessor : public FUnknown {
  virtual tresult VST3_CALL setBusArrangements(SpeakerArrangement* inputs, int32 numIns, SpeakerArrangement* outputs, int32 numOuts) = 0;
  virtual tresult VST3_CALL getBusArrangement(int32 dir, int32 index, SpeakerArrangement& arr) = 0;
  virtual tresult VST3_CALL canProcessSampleSize(int32 symbolicSampleSize) = 0;
  virtual uint32 VST3_CALL getLatencySamples() = 0;
  virtual tresult VST3_CALL setupProcessing(ProcessSetup& setup) = 0;
  virtual tresult VST3_CALL setProcessing(uint8_t state) = 0;
  virtual tresult VST3_CALL process(ProcessData& data) = 0;
  virtual uint32 VST3_CALL getTailSamples() = 0;
};

struct ParameterInfo {
  ParamID id;
  String128 title;
  String128 shortTitle;
  String128 units;
  int32 stepCount;
  ParamValue defaultNormalizedValue;
  int32 unitId;
  int32 flags;
};

struct IComponentHandler;

struct IEditController : public IPluginBase {
  virtual tresult VST3_CALL setComponentState(IBStream* state) = 0;
  virtual tresult VST3_CALL setState(IBStream* state) = 0;
  virtual tresult VST3_CALL getState(IBStream* state) = 0;
  virtual int32 VST3_CALL getParameterCount() = 0;
  virtual tresult VST3_CALL getParameterInfo(int32 paramIndex, ParameterInfo& info) = 0;
  virtual tresult VST3_CALL getParamStringByValue(ParamID id, ParamValue valueNormalized, String128 string) = 0;
  virtual tresult VST3_CALL getParamValueByString(ParamID id, char16_t* string, ParamValue& valueNormalized) = 0;
  virtual ParamValue VST3_CALL normalizedParamToPlain(ParamID id, ParamValue valueNormalized) = 0;
  virtual ParamValue VST3_CALL plainParamToNormalized(ParamID id, ParamValue plainValue) = 0;
  virtual ParamValue VST3_CALL getParamNormalized(ParamID id) = 0;
  virtual tresult VST3_CALL setParamNormalized(ParamID id, ParamValue value) = 0;
  virtual tresult VST3_CALL setComponentHandler(IComponentHandler* handler) = 0;
  virtual void* VST3_CALL createView(const char* name) = 0;
};

struct IConnectionPoint : public FUnknown {
  virtual tresult VST3_CALL connect(IConnectionPoint* other) = 0;
  virtual tresult VST3_CALL disconnect(IConnectionPoint* other) = 0;
  virtual tresult VST3_CALL notify(void* message) = 0;
};

struct ViewRect {
  int32 left;
  int32 top;
  int32 right;
  int32 bottom;
};

struct IPlugFrame;

struct IPlugView : public FUnknown {
  virtual tresult VST3_CALL isPlatformTypeSupported(const char* type) = 0;
  virtual tresult VST3_CALL attached(void* parent, const char* type) = 0;
  virtual tresult VST3_CALL removed() = 0;
  virtual tresult VST3_CALL onWheel(float distance) = 0;
  virtual tresult VST3_CALL onKeyDown(char16_t key, int16_t keyCode, int16_t modifiers) = 0;
  virtual tresult VST3_CALL onKeyUp(char16_t key, int16_t keyCode, int16_t modifiers) = 0;
  virtual tresult VST3_CALL getSize(ViewRect* size) = 0;
  virtual tresult VST3_CALL onSize(ViewRect* newSize) = 0;
  virtual tresult VST3_CALL onFocus(uint8_t state) = 0;
  virtual tresult VST3_CALL setFrame(IPlugFrame* frame) = 0;
  virtual tresult VST3_CALL canResize() = 0;
  virtual tresult VST3_CALL checkSizeConstraint(ViewRect* rect) = 0;
};

struct IPlugFrame : public FUnknown {
  virtual tresult VST3_CALL resizeView(IPlugView* view, ViewRect* newSize) = 0;
};

struct IHostApplication : public FUnknown {
  virtual tresult VST3_CALL getName(String128 name) = 0;
  virtual tresult VST3_CALL createInstance(TUID cid, TUID _iid, void** obj) = 0;
};

using GetFactoryProc = IPluginFactory*(VST3_CALL*)();

} // namespace hexa_vst
