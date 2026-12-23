cmake_minimum_required(VERSION 3.22)
project(HexaNativeHost VERSION 0.2.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(HEXA_ENABLE_VST2 "Enable VST2 hosting (requires VST2 SDK path)" OFF)
set(HEXA_VST2_SDK_PATH "" CACHE PATH "Path to Steinberg VST2 SDK root")
set(HEXA_ASIO_SDK_PATH "" CACHE PATH "Path to Steinberg ASIO SDK root")

include(FetchContent)

# Fetch JUCE 8.0.4
FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG 8.0.4
    GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(JUCE)

# Fetch nlohmann/json
FetchContent_Declare(
    json
    GIT_REPOSITORY https://github.com/nlohmann/json.git
    GIT_TAG v3.11.3
    GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(json)

juce_add_gui_app(HexaNativeHost
    PRODUCT_NAME "Hexa Native Host"
    COMPANY_NAME "Hexa Studio"
    BUNDLE_ID "com.hexastudio.nativehost"
    VERSION "0.2.0"
)

target_sources(HexaNativeHost PRIVATE
    Source/Main.cpp
    Source/AudioHostEngine.h
    Source/AudioHostEngine.cpp
)

set(HEXA_PLUGINHOST_VST_DEF 0)
if(HEXA_ENABLE_VST2 AND EXISTS "${HEXA_VST2_SDK_PATH}")
    set(HEXA_PLUGINHOST_VST_DEF 1)
    target_include_directories(HexaNativeHost PRIVATE "${HEXA_VST2_SDK_PATH}")
endif()

set(HEXA_ASIO_DEF 0)
if(WIN32 AND EXISTS "${HEXA_ASIO_SDK_PATH}/common/iasiodrv.h")
    set(HEXA_ASIO_DEF 1)
    target_include_directories(HexaNativeHost PRIVATE "${HEXA_ASIO_SDK_PATH}/common")
endif()

target_compile_definitions(HexaNativeHost PRIVATE
    JUCE_PLUGINHOST_VST3=1
    JUCE_PLUGINHOST_VST=${HEXA_PLUGINHOST_VST_DEF}
    JUCE_PLUGINHOST_AU=$<IF:$<BOOL:${APPLE}>,1,0>
    JUCE_WASAPI=$<IF:$<BOOL:${WIN32}>,1,0>
    JUCE_DIRECTSOUND=$<IF:$<BOOL:${WIN32}>,1,0>
    JUCE_ASIO=${HEXA_ASIO_DEF}
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JUCE_MODAL_LOOPS_PERMITTED=1
    JUCE_APPLICATION_NAME_STRING="HexaNativeHost"
    JUCE_APPLICATION_VERSION_STRING="0.2.0"
)

target_link_libraries(HexaNativeHost PRIVATE
    juce::juce_audio_utils
    juce::juce_audio_processors
    juce::juce_audio_devices
    juce::juce_audio_basics
    juce::juce_gui_basics
    juce::juce_gui_extra
    juce::juce_events
    juce::juce_core
    nlohmann_json::nlohmann_json
)

# Copy compiled executable into native-host/dist for electron-builder extraResources
add_custom_command(TARGET HexaNativeHost POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "${CMAKE_CURRENT_SOURCE_DIR}/dist"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different "$<TARGET_FILE:HexaNativeHost>" "${CMAKE_CURRENT_SOURCE_DIR}/dist/$<TARGET_FILE_NAME:HexaNativeHost>"
)
