cmake_minimum_required(VERSION 3.20)
project(HexaOnlineSetup VERSION 1.0.0 LANGUAGES CXX)

cmake_policy(SET CMP0091 NEW)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(MSVC)
    # Static CRT (/MT) so Hexa-Online-Setup.exe runs on a clean Windows machine
    # BEFORE Microsoft VC++ Runtime is downloaded and installed.
    set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()

include(FetchContent)

FetchContent_Declare(
    json
    GIT_REPOSITORY https://github.com/nlohmann/json.git
    GIT_TAG v3.11.3
    GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(json)

set(HEXA_LAUNCHER_SOURCES
    Source/Main.cpp
    Source/LauncherCore.hpp
    generated_manifest.hpp
)

if(WIN32)
    list(APPEND HEXA_LAUNCHER_SOURCES Source/Launcher.rc)
    add_executable(Hexa-Online-Setup WIN32 ${HEXA_LAUNCHER_SOURCES})
else()
    add_executable(Hexa-Online-Setup ${HEXA_LAUNCHER_SOURCES})
endif()

target_include_directories(Hexa-Online-Setup PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}"
    "${CMAKE_CURRENT_SOURCE_DIR}/Source"
)

target_link_libraries(Hexa-Online-Setup PRIVATE nlohmann_json::nlohmann_json)

if(WIN32)
    target_compile_definitions(Hexa-Online-Setup PRIVATE
        UNICODE
        _UNICODE
        NOMINMAX
        WIN32_LEAN_AND_MEAN
        _CRT_SECURE_NO_WARNINGS
    )
    target_link_libraries(Hexa-Online-Setup PRIVATE
        winhttp
        bcrypt
        gdiplus
        dwmapi
        comctl32
        shell32
        shlwapi
        ole32
        advapi32
        user32
        gdi32
    )
    if(MSVC)
        target_compile_options(Hexa-Online-Setup PRIVATE /W4 /permissive- /utf-8)
        target_link_options(Hexa-Online-Setup PRIVATE
            "/MANIFESTUAC:level='requireAdministrator' uiAccess='false'"
        )
    endif()
endif()

set_target_properties(Hexa-Online-Setup PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/dist"
    RUNTIME_OUTPUT_DIRECTORY_RELEASE "${CMAKE_CURRENT_SOURCE_DIR}/dist"
    RUNTIME_OUTPUT_DIRECTORY_DEBUG "${CMAKE_CURRENT_SOURCE_DIR}/dist"
)
