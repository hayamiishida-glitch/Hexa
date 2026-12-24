#include "LauncherCore.hpp"

#ifndef _WIN32
#include <iostream>
int main(int argc, char** argv) {
    if (argc > 1 && std::string(argv[1]) == "--self-test") {
        hexa::launcher::ReleaseManifest manifest;
        std::string err;
        const bool ok = hexa::launcher::parseManifestJson(HEXA_DEFAULT_MIRRORS_JSON, manifest, err);
        std::cout << "{\"ok\":" << (ok ? "true" : "false")
                  << ",\"platform\":\"non-win32\",\"packages\":" << manifest.packages.size() << "}\n";
        return ok ? 0 : 1;
    }
    std::cerr << "Hexa-Online-Setup targets Windows x64.\n";
    return 1;
}
#else

#include <windows.h>
#include <windowsx.h>
#include <winhttp.h>
#include <bcrypt.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <objidl.h>
#include <shellapi.h>
#include <shlobj.h>

#include <algorithm>
namespace Gdiplus {
using std::max;
using std::min;
}
#include <gdiplus.h>

#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iomanip>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

namespace fs = std::filesystem;

namespace {

constexpr UINT WM_APP_REFRESH = WM_APP + 101;
constexpr int IDC_MIRROR_EDIT = 1001;
constexpr int WIN_W = 720;
constexpr int WIN_H = 560;

std::wstring utf8ToWide(const std::string& str) {
    if (str.empty()) return L"";
    const int len = MultiByteToWideChar(CP_UTF8, 0, str.data(), static_cast<int>(str.size()), nullptr, 0);
    if (len <= 0) return L"";
    std::wstring out(static_cast<size_t>(len), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, str.data(), static_cast<int>(str.size()), out.data(), len);
    return out;
}

std::string wideToUtf8(const std::wstring& wstr) {
    if (wstr.empty()) return "";
    const int len = WideCharToMultiByte(CP_UTF8, 0, wstr.data(), static_cast<int>(wstr.size()), nullptr, 0, nullptr, nullptr);
    if (len <= 0) return "";
    std::string out(static_cast<size_t>(len), '\0');
    WideCharToMultiByte(CP_UTF8, 0, wstr.data(), static_cast<int>(wstr.size()), out.data(), len, nullptr, nullptr);
    return out;
}

std::string sha256BufferHex(const void* data, size_t size) {
    BCRYPT_ALG_HANDLE hAlg = nullptr;
    BCRYPT_HASH_HANDLE hHash = nullptr;
    DWORD hashObjSize = 0;
    DWORD cbData = 0;
    if (BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_SHA256_ALGORITHM, nullptr, 0) != 0) return "";
    if (BCryptGetProperty(hAlg, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&hashObjSize), sizeof(DWORD), &cbData, 0) != 0) {
        BCryptCloseAlgorithmProvider(hAlg, 0);
        return "";
    }
    std::vector<BYTE> hashObj(hashObjSize);
    std::array<BYTE, 32> digest{};
    std::string hex;
    if (BCryptCreateHash(hAlg, &hHash, hashObj.data(), hashObjSize, nullptr, 0, 0) == 0) {
        if (size == 0 || BCryptHashData(hHash, reinterpret_cast<PUCHAR>(const_cast<void*>(data)), static_cast<ULONG>(size), 0) == 0) {
            if (BCryptFinishHash(hHash, digest.data(), static_cast<ULONG>(digest.size()), 0) == 0) {
                std::ostringstream oss;
                for (BYTE b : digest) {
                    oss << std::hex << std::setw(2) << std::setfill('0') << static_cast<int>(b);
                }
                hex = oss.str();
            }
        }
        BCryptDestroyHash(hHash);
    }
    BCryptCloseAlgorithmProvider(hAlg, 0);
    return hex;
}

std::string getExecutableDirUtf8() {
    wchar_t buf[MAX_PATH]{};
    const DWORD n = GetModuleFileNameW(nullptr, buf, MAX_PATH);
    if (n == 0) return "";
    return wideToUtf8(fs::path(buf).parent_path().wstring());
}

std::wstring getProgramDataDir() {
    wchar_t* pathPtr = nullptr;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_ProgramData, 0, nullptr, &pathPtr)) && pathPtr) {
        std::wstring res(pathPtr);
        CoTaskMemFree(pathPtr);
        return res;
    }
    wchar_t envBuf[MAX_PATH]{};
    GetEnvironmentVariableW(L"ProgramData", envBuf, MAX_PATH);
    return envBuf[0] ? std::wstring(envBuf) : L"C:\\ProgramData";
}

std::wstring getTempWorkDir() {
    wchar_t tmp[MAX_PATH]{};
    GetTempPathW(MAX_PATH, tmp);
    fs::path dir = fs::path(tmp) / L"HexaOnlineSetup";
    std::error_code ec;
    fs::create_directories(dir, ec);
    return dir.wstring();
}

bool isVcRedistX64Installed() {
    HKEY hKey = nullptr;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\x64", 0, KEY_READ | KEY_WOW64_64KEY, &hKey) != ERROR_SUCCESS) {
        return false;
    }
    DWORD installed = 0;
    DWORD cb = sizeof(installed);
    const LONG rc = RegQueryValueExW(hKey, L"Installed", nullptr, nullptr, reinterpret_cast<LPBYTE>(&installed), &cb);
    RegCloseKey(hKey);
    return rc == ERROR_SUCCESS && installed == 1;
}

bool isFlexAsioInstalled() {
    HKEY hKey = nullptr;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\ASIO\\FlexASIO", 0, KEY_READ | KEY_WOW64_64KEY, &hKey) != ERROR_SUCCESS) {
        return false;
    }
    RegCloseKey(hKey);
    return true;
}

std::wstring findInstalledHexaExe() {
    std::vector<fs::path> candidates;
    wchar_t pf[MAX_PATH]{};
    if (GetEnvironmentVariableW(L"ProgramFiles", pf, MAX_PATH) > 0) {
        candidates.push_back(fs::path(pf) / L"Hexa" / L"Hexa.exe");
    }
    wchar_t localApp[MAX_PATH]{};
    if (GetEnvironmentVariableW(L"LOCALAPPDATA", localApp, MAX_PATH) > 0) {
        candidates.push_back(fs::path(localApp) / L"Programs" / L"Hexa" / L"Hexa.exe");
    }
    for (const auto& c : candidates) {
        std::error_code ec;
        if (fs::exists(c, ec)) return c.wstring();
    }
    return L"";
}

void ensureStarterFlexAsioToml() {
    wchar_t userProfile[MAX_PATH]{};
    if (GetEnvironmentVariableW(L"USERPROFILE", userProfile, MAX_PATH) == 0) return;
    fs::path tomlPath = fs::path(userProfile) / L"FlexASIO.toml";
    std::error_code ec;
    if (fs::exists(tomlPath, ec)) return;
    std::ofstream out(tomlPath, std::ios::binary);
    if (!out) return;
    out << "# Hexa Studio starter FlexASIO configuration\n"
        << "backend = \"Windows WASAPI\"\n"
        << "bufferSizeSamples = 256\n\n"
        << "[input]\n"
        << "wasapiExclusiveMode = false\n\n"
        << "[output]\n"
        << "wasapiExclusiveMode = false\n";
}

enum class PkgState {
    Pending,
    AlreadyReady,
    Downloading,
    Verifying,
    Installing,
    Done,
    Skipped,
    Failed
};

struct UiPackageRow {
    hexa::launcher::PackageSpec spec;
    bool selected = true;
    bool alreadyPresent = false;
    PkgState status = PkgState::Pending;
    std::uint64_t bytesDone = 0;
    std::uint64_t bytesTotal = 0;
    std::string activeMirror;
    std::string detail;
};

struct LauncherUiState {
    std::mutex mu;
    bool manifestLoaded = false;
    bool busy = false;
    bool finished = false;
    bool failed = false;
    bool includeSoundBanks = true;
    bool mirrorEditing = false;
    std::string version = "1.0.0-beta.1";
    std::string sourceLabel = "Default Mirrors";
    std::string activeMirrorLabel = "Hugging Face Hub";
    std::string headline = "Ready to install Hexa Studio";
    std::string subline = "Installs FlexASIO first for low-latency ASIO audio, then Hexa Studio.";
    std::string customManifestUrl;
    double overallProgress = 0.0; // 0..1
    double speedMBps = 0.0;
    std::vector<UiPackageRow> rows;
    std::wstring installedHexaPath;
};

LauncherUiState g_state;
std::atomic<bool> g_cancelRequested{false};
HWND g_hwnd = nullptr;
HWND g_editMirror = nullptr;
HBRUSH g_editBgBrush = nullptr;
HFONT g_editFont = nullptr;

// Hit-test rectangles computed during paint
RECT g_rcInstallBtn{};
RECT g_rcEditMirrorBtn{};
RECT g_rcLoadMirrorBtn{};
RECT g_rcSoundBankCheck{};
int g_hoveredZone = 0; // 1=Install/Cancel/Launch, 2=EditMirrorToggle, 3=LoadMirror, 4=SoundBankToggle

void notifyUi() {
    if (g_hwnd && IsWindow(g_hwnd)) {
        PostMessageW(g_hwnd, WM_APP_REFRESH, 0, 0);
    }
}

struct CrackedHttpsUrl {
    std::wstring host;
    INTERNET_PORT port = INTERNET_DEFAULT_HTTPS_PORT;
    std::wstring path;
};

bool crackHttpsUrl(const std::string& url, CrackedHttpsUrl& out, std::string& err) {
    if (!hexa::launcher::isSafeHttpsUrl(url)) {
        err = "Blocked unsafe or non-HTTPS URL.";
        return false;
    }
    const std::wstring wurl = utf8ToWide(url);
    URL_COMPONENTS uc{};
    uc.dwStructSize = sizeof(uc);
    wchar_t hostBuf[256]{};
    wchar_t pathBuf[4096]{};
    uc.lpszHostName = hostBuf;
    uc.dwHostNameLength = static_cast<DWORD>(std::size(hostBuf));
    uc.lpszUrlPath = pathBuf;
    uc.dwUrlPathLength = static_cast<DWORD>(std::size(pathBuf));
    if (!WinHttpCrackUrl(wurl.c_str(), static_cast<DWORD>(wurl.size()), 0, &uc)) {
        err = "Could not parse HTTPS URL.";
        return false;
    }
    if (uc.nScheme != INTERNET_SCHEME_HTTPS || uc.dwHostNameLength == 0) {
        err = "Only HTTPS URLs are supported.";
        return false;
    }
    out.host.assign(hostBuf, uc.dwHostNameLength);
    out.port = uc.nPort ? uc.nPort : INTERNET_DEFAULT_HTTPS_PORT;
    out.path = (uc.dwUrlPathLength > 0) ? std::wstring(pathBuf, uc.dwUrlPathLength) : L"/";
    return true;
}

std::string resolveRedirectUrl(const std::string& baseUrl, const std::wstring& location) {
    const std::string loc = hexa::launcher::trimAscii(wideToUtf8(location));
    if (loc.empty()) return "";
    if (hexa::launcher::toLowerAscii(loc.substr(0, 8)) == "https://" ||
        hexa::launcher::toLowerAscii(loc.substr(0, 7)) == "http://") {
        return loc;
    }
    // Relative path against base origin
    const size_t schemeEnd = baseUrl.find("://");
    if (schemeEnd == std::string::npos) return "";
    const size_t pathStart = baseUrl.find('/', schemeEnd + 3);
    const std::string origin = (pathStart == std::string::npos) ? baseUrl : baseUrl.substr(0, pathStart);
    if (loc.front() == '/') return origin + loc;
    return origin + "/" + loc;
}

bool winHttpFetchTextOrFile(const std::string& url,
                            std::string* outText,
                            const fs::path* outFilePath,
                            std::uint64_t expectedBytes,
                            const std::string& expectedSha256,
                            std::string& outSha256,
                            std::string& outError,
                            const std::function<void(std::uint64_t done, std::uint64_t total, double mbps)>& onProgress) {
    std::string currentUrl = url;
    for (int hop = 0; hop < 7; ++hop) {
        if (g_cancelRequested.load()) {
            outError = "Canceled by user.";
            return false;
        }
        CrackedHttpsUrl cracked;
        if (!crackHttpsUrl(currentUrl, cracked, outError)) {
            return false;
        }

        HINTERNET hSession = WinHttpOpen(L"Hexa-Online-Setup/1.0",
                                         WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                                         WINHTTP_NO_PROXY_NAME,
                                         WINHTTP_NO_PROXY_BYPASS,
                                         0);
        if (!hSession) {
            outError = "Failed to initialize Windows HTTP session.";
            return false;
        }
        WinHttpSetTimeouts(hSession, 15000, 15000, 30000, 60000);

        HINTERNET hConnect = WinHttpConnect(hSession, cracked.host.c_str(), cracked.port, 0);
        if (!hConnect) {
            WinHttpCloseHandle(hSession);
            outError = "Could not connect to " + wideToUtf8(cracked.host);
            return false;
        }

        HINTERNET hRequest = WinHttpOpenRequest(hConnect,
                                                L"GET",
                                                cracked.path.c_str(),
                                                nullptr,
                                                WINHTTP_NO_REFERER,
                                                WINHTTP_DEFAULT_ACCEPT_TYPES,
                                                WINHTTP_FLAG_SECURE);
        if (!hRequest) {
            WinHttpCloseHandle(hConnect);
            WinHttpCloseHandle(hSession);
            outError = "Failed to create HTTPS request.";
            return false;
        }

        DWORD disableRedirects = WINHTTP_DISABLE_REDIRECTS;
        WinHttpSetOption(hRequest, WINHTTP_OPTION_DISABLE_FEATURE, &disableRedirects, sizeof(disableRedirects));

        const BOOL sent = WinHttpSendRequest(hRequest,
                                             WINHTTP_NO_ADDITIONAL_HEADERS,
                                             0,
                                             WINHTTP_NO_REQUEST_DATA,
                                             0,
                                             0,
                                             0);
        if (!sent || !WinHttpReceiveResponse(hRequest, nullptr)) {
            WinHttpCloseHandle(hRequest);
            WinHttpCloseHandle(hConnect);
            WinHttpCloseHandle(hSession);
            outError = "Network request failed for " + wideToUtf8(cracked.host);
            return false;
        }

        DWORD statusCode = 0;
        DWORD scSize = sizeof(statusCode);
        WinHttpQueryHeaders(hRequest,
                            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                            WINHTTP_HEADER_NAME_BY_INDEX,
                            &statusCode,
                            &scSize,
                            WINHTTP_NO_HEADER_INDEX);

        if (statusCode == 301 || statusCode == 302 || statusCode == 303 || statusCode == 307 || statusCode == 308) {
            DWORD locSize = 0;
            WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_LOCATION, WINHTTP_HEADER_NAME_BY_INDEX, nullptr, &locSize, WINHTTP_NO_HEADER_INDEX);
            std::wstring locBuf(locSize / sizeof(wchar_t) + 2, L'\0');
            if (locSize > 0 && WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_LOCATION, WINHTTP_HEADER_NAME_BY_INDEX, locBuf.data(), &locSize, WINHTTP_NO_HEADER_INDEX)) {
                locBuf.resize(wcslen(locBuf.c_str()));
                std::string nextUrl = resolveRedirectUrl(currentUrl, locBuf);
                WinHttpCloseHandle(hRequest);
                WinHttpCloseHandle(hConnect);
                WinHttpCloseHandle(hSession);
                if (!hexa::launcher::isSafeHttpsUrl(nextUrl)) {
                    outError = "Blocked unsafe redirect target.";
                    return false;
                }
                currentUrl = std::move(nextUrl);
                continue;
            }
        }

        if (statusCode < 200 || statusCode >= 300) {
            WinHttpCloseHandle(hRequest);
            WinHttpCloseHandle(hConnect);
            WinHttpCloseHandle(hSession);
            outError = "Mirror returned HTTP " + std::to_string(statusCode);
            return false;
        }

        wchar_t lenBuf[64]{};
        DWORD lenBufCb = sizeof(lenBuf);
        std::uint64_t totalBytes = expectedBytes;
        if (WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_HEADER_NAME_BY_INDEX, lenBuf, &lenBufCb, WINHTTP_NO_HEADER_INDEX)) {
            const unsigned long long cl = std::wcstoull(lenBuf, nullptr, 10);
            if (cl > 0) totalBytes = cl;
        }

        BCRYPT_ALG_HANDLE hAlg = nullptr;
        BCRYPT_HASH_HANDLE hHash = nullptr;
        std::vector<BYTE> hashObj;
        if (outFilePath) {
            if (BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_SHA256_ALGORITHM, nullptr, 0) != 0) {
                WinHttpCloseHandle(hRequest);
                WinHttpCloseHandle(hConnect);
                WinHttpCloseHandle(hSession);
                outError = "Could not initialize SHA-256 provider.";
                return false;
            }
            DWORD hashObjSize = 0, cbData = 0;
            BCryptGetProperty(hAlg, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&hashObjSize), sizeof(DWORD), &cbData, 0);
            hashObj.resize(hashObjSize);
            if (BCryptCreateHash(hAlg, &hHash, hashObj.data(), hashObjSize, nullptr, 0, 0) != 0) {
                BCryptCloseAlgorithmProvider(hAlg, 0);
                WinHttpCloseHandle(hRequest);
                WinHttpCloseHandle(hConnect);
                WinHttpCloseHandle(hSession);
                outError = "Could not create SHA-256 hash handle.";
                return false;
            }
        }

        fs::path partPath;
        std::ofstream fileOut;
        if (outFilePath) {
            partPath = *outFilePath;
            partPath += L".part";
            std::error_code ec;
            fs::create_directories(outFilePath->parent_path(), ec);
            fileOut.open(partPath, std::ios::binary | std::ios::trunc);
            if (!fileOut) {
                if (hHash) BCryptDestroyHash(hHash);
                if (hAlg) BCryptCloseAlgorithmProvider(hAlg, 0);
                WinHttpCloseHandle(hRequest);
                WinHttpCloseHandle(hConnect);
                WinHttpCloseHandle(hSession);
                outError = "Could not create temporary download file.";
                return false;
            }
        }

        std::string textAccum;
        std::vector<BYTE> buf(65536);
        std::uint64_t downloaded = 0;
        const auto startTime = std::chrono::steady_clock::now();
        auto lastEmit = startTime;
        bool readOk = true;

        while (true) {
            if (g_cancelRequested.load()) {
                readOk = false;
                outError = "Canceled by user.";
                break;
            }
            DWORD avail = 0;
            if (!WinHttpQueryDataAvailable(hRequest, &avail)) {
                readOk = false;
                outError = "Network stream interrupted.";
                break;
            }
            if (avail == 0) break;

            DWORD toRead = (std::min)(avail, static_cast<DWORD>(buf.size()));
            DWORD actuallyRead = 0;
            if (!WinHttpReadData(hRequest, buf.data(), toRead, &actuallyRead)) {
                readOk = false;
                outError = "Error reading from mirror.";
                break;
            }
            if (actuallyRead == 0) break;

            if (outText) {
                if (textAccum.size() + actuallyRead > 4 * 1024 * 1024) {
                    readOk = false;
                    outError = "Manifest response exceeds 4 MB safety limit.";
                    break;
                }
                textAccum.append(reinterpret_cast<const char*>(buf.data()), actuallyRead);
            }
            if (outFilePath) {
                fileOut.write(reinterpret_cast<const char*>(buf.data()), actuallyRead);
                if (!fileOut) {
                    readOk = false;
                    outError = "Disk write failed (check free space).";
                    break;
                }
                BCryptHashData(hHash, buf.data(), actuallyRead, 0);
            }

            downloaded += actuallyRead;
            const auto now = std::chrono::steady_clock::now();
            if (onProgress && (now - lastEmit > std::chrono::milliseconds(90) || (totalBytes > 0 && downloaded >= totalBytes))) {
                lastEmit = now;
                const double secs = (std::max)(0.05, std::chrono::duration<double>(now - startTime).count());
                const double mbps = (static_cast<double>(downloaded) / (1024.0 * 1024.0)) / secs;
                onProgress(downloaded, totalBytes, mbps);
            }
        }

        if (outFilePath) fileOut.close();

        if (readOk && outFilePath) {
            std::array<BYTE, 32> digest{};
            BCryptFinishHash(hHash, digest.data(), static_cast<ULONG>(digest.size()), 0);
            std::ostringstream oss;
            for (BYTE b : digest) {
                oss << std::hex << std::setw(2) << std::setfill('0') << static_cast<int>(b);
            }
            outSha256 = oss.str();
        }
        if (hHash) BCryptDestroyHash(hHash);
        if (hAlg) BCryptCloseAlgorithmProvider(hAlg, 0);
        WinHttpCloseHandle(hRequest);
        WinHttpCloseHandle(hConnect);
        WinHttpCloseHandle(hSession);

        if (!readOk) {
            if (!partPath.empty()) {
                std::error_code ec;
                fs::remove(partPath, ec);
            }
            return false;
        }

        if (outFilePath) {
            if (downloaded == 0) {
                std::error_code ec;
                fs::remove(partPath, ec);
                outError = "Mirror returned an empty file.";
                return false;
            }
            if (!expectedSha256.empty() && hexa::launcher::toLowerAscii(outSha256) != hexa::launcher::toLowerAscii(expectedSha256)) {
                std::error_code ec;
                fs::remove(partPath, ec);
                outError = "SHA-256 verification failed (" + outSha256.substr(0, 12) + " != " + expectedSha256.substr(0, 12) + ").";
                return false;
            }
            std::error_code ec;
            fs::remove(*outFilePath, ec);
            fs::rename(partPath, *outFilePath, ec);
            if (ec) {
                outError = "Could not move downloaded file into staging folder.";
                return false;
            }
        } else if (outText) {
            *outText = std::move(textAccum);
        }
        return true;
    }

    outError = "Too many redirects.";
    return false;
}

bool verifyMagicHeader(const fs::path& filePath, const std::string& kind, std::string& outError) {
    std::ifstream in(filePath, std::ios::binary);
    if (!in) {
        outError = "Downloaded file could not be opened.";
        return false;
    }
    char hdr[4]{};
    in.read(hdr, 2);
    if (!in) {
        outError = "Downloaded file is truncated.";
        return false;
    }
    if (kind == "exe" && (hdr[0] != 'M' || hdr[1] != 'Z')) {
        outError = "Downloaded installer does not have a valid Windows PE (MZ) signature.";
        return false;
    }
    if (kind == "zip" && (hdr[0] != 'P' || hdr[1] != 'K')) {
        outError = "Downloaded SoundBank archive is not a valid ZIP archive.";
        return false;
    }
    return true;
}

bool runExecutableWait(const fs::path& exePath, const std::string& args, DWORD& outExitCode, std::string& outError) {
    std::wstring cmd = L"\"" + exePath.wstring() + L"\"";
    if (!args.empty()) {
        cmd += L" " + utf8ToWide(args);
    }
    std::vector<wchar_t> cmdMutable(cmd.begin(), cmd.end());
    cmdMutable.push_back(L'\0');

    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(exePath.c_str(), cmdMutable.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) {
        outError = "Failed to launch installer process (error " + std::to_string(GetLastError()) + ").";
        return false;
    }

    WaitForSingleObject(pi.hProcess, INFINITE);
    GetExitCodeProcess(pi.hProcess, &outExitCode);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return true;
}

bool extractSoundBankZipSafe(const fs::path& zipPath, const fs::path& destDir, std::string& outError) {
    std::error_code ec;
    fs::create_directories(destDir, ec);

    SetEnvironmentVariableW(L"HEXA_ZIP_PATH", zipPath.c_str());
    SetEnvironmentVariableW(L"HEXA_DEST_DIR", destDir.c_str());

    const wchar_t* psCmd =
        L"$ErrorActionPreference='Stop';"
        L"Add-Type -AssemblyName System.IO.Compression.FileSystem;"
        L"$zipPath=[System.IO.Path]::GetFullPath($env:HEXA_ZIP_PATH);"
        L"$destRoot=[System.IO.Path]::GetFullPath($env:HEXA_DEST_DIR);"
        L"if(-not $destRoot.EndsWith([System.IO.Path]::DirectorySeparatorChar)){$destRoot+=[System.IO.Path]::DirectorySeparatorChar};"
        L"New-Item -ItemType Directory -Force -Path $destRoot|Out-Null;"
        L"$zip=[System.IO.Compression.ZipFile]::OpenRead($zipPath);"
        L"try{"
        L"  $n=0;"
        L"  foreach($e in $zip.Entries){"
        L"    if([string]::IsNullOrEmpty($e.Name) -or $e.FullName.StartsWith('__MACOSX/')){continue};"
        L"    $n++; if($n -gt 5000){throw 'Too many archive entries.'};"
        L"    $target=[System.IO.Path]::GetFullPath([System.IO.Path]::Combine($destRoot,$e.FullName));"
        L"    if(-not $target.StartsWith($destRoot,[System.StringComparison]::OrdinalIgnoreCase)){throw 'Blocked unsafe archive path.'};"
        L"    $p=[System.IO.Path]::GetDirectoryName($target); if($p){New-Item -ItemType Directory -Force -Path $p|Out-Null};"
        L"    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e,$target,$true)"
        L"  }"
        L"}finally{$zip.Dispose()}";

    std::wstring fullCmd = std::wstring(L"powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"") + psCmd + L"\"";
    std::vector<wchar_t> cmdMutable(fullCmd.begin(), fullCmd.end());
    cmdMutable.push_back(L'\0');

    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(nullptr, cmdMutable.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) {
        outError = "Failed to invoke PowerShell ZIP extractor.";
        return false;
    }
    WaitForSingleObject(pi.hProcess, 10 * 60 * 1000);
    DWORD exitCode = 1;
    GetExitCodeProcess(pi.hProcess, &exitCode);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    if (exitCode != 0) {
        outError = "SoundBank extraction failed (exit code " + std::to_string(exitCode) + ").";
        return false;
    }
    return true;
}

hexa::launcher::ReleaseManifest loadInitialManifest(const std::string& customUrl = "") {
    hexa::launcher::ReleaseManifest manifest;
    std::string err;

    // 1. User-entered custom HTTPS mirror override
    if (!customUrl.empty()) {
        std::string text, sha;
        if (winHttpFetchTextOrFile(customUrl, &text, nullptr, 0, "", sha, err, nullptr)) {
            if (hexa::launcher::parseManifestJson(text, manifest, err, "Custom Fork Mirror")) {
                return manifest;
            }
        }
    }

    // 2. Local mirrors.json placed beside Hexa-Online-Setup.exe (easy offline/fork customization)
    const fs::path sidecar = fs::path(utf8ToWide(getExecutableDirUtf8())) / L"mirrors.json";
    std::error_code ec;
    if (fs::exists(sidecar, ec)) {
        std::ifstream in(sidecar, std::ios::binary);
        std::ostringstream ss;
        ss << in.rdbuf();
        if (hexa::launcher::parseManifestJson(ss.str(), manifest, err, "Local mirrors.json")) {
            return manifest;
        }
    }

    // 3. Built-in default manifest + refresh from official HF / GitHub raw manifestUrls if reachable
    hexa::launcher::ReleaseManifest embedded;
    hexa::launcher::parseManifestJson(HEXA_DEFAULT_MIRRORS_JSON, embedded, err, "Built-in Manifest");

    for (const auto& mUrl : embedded.manifestUrls) {
        std::string text, sha;
        if (winHttpFetchTextOrFile(mUrl, &text, nullptr, 0, "", sha, err, nullptr)) {
            const std::string label = (mUrl.find("huggingface.co") != std::string::npos)
                ? "Hugging Face Hub"
                : "GitHub Raw Mirror";
            if (hexa::launcher::parseManifestJson(text, manifest, err, label)) {
                return manifest;
            }
        }
    }

    return embedded;
}

void applyManifestToState(const hexa::launcher::ReleaseManifest& manifest, bool preserveSoundBankChoice) {
    std::lock_guard<std::mutex> lock(g_state.mu);
    g_state.manifestLoaded = true;
    g_state.version = manifest.version;
    g_state.sourceLabel = manifest.sourceLabel;
    if (!manifest.manifestUrls.empty() && g_state.customManifestUrl.empty()) {
        g_state.customManifestUrl = manifest.manifestUrls.front();
    }
    if (!preserveSoundBankChoice) {
        g_state.includeSoundBanks = true;
    }

    const bool vcPresent = isVcRedistX64Installed();
    const bool asioPresent = isFlexAsioInstalled();

    g_state.rows.clear();
    for (const auto& pkg : manifest.packages) {
        UiPackageRow row;
        row.spec = pkg;
        if (pkg.key == "vcredist_x64") {
            row.alreadyPresent = vcPresent;
            row.status = vcPresent ? PkgState::AlreadyReady : PkgState::Pending;
            row.detail = vcPresent ? "Detected on system (will verify)" : "Installs before driver & DAW";
        } else if (pkg.key == "flexasio") {
            row.alreadyPresent = asioPresent;
            row.status = asioPresent ? PkgState::AlreadyReady : PkgState::Pending;
            row.detail = asioPresent ? "Registered on system (will verify)" : "Installed first for ASIO audio";
        } else if (pkg.key == "soundbanks_core") {
            row.selected = g_state.includeSoundBanks;
            row.status = row.selected ? PkgState::Pending : PkgState::Skipped;
            row.detail = "FluidR3 GM (MIT) + GeneralUser GS";
        } else {
            row.detail = "Hexa Desktop + JUCE Audio & VST Host";
        }
        if (!pkg.mirrors.empty()) {
            row.activeMirror = pkg.mirrors.front().label;
        }
        row.bytesTotal = pkg.bytes;
        g_state.rows.push_back(std::move(row));
    }
    g_state.headline = "Ready to install Hexa Studio v" + manifest.version;
    g_state.subline = "Source: " + manifest.sourceLabel + "  •  Installs FlexASIO first, then Hexa Studio.";
}

void runInstallWorker() {
    g_cancelRequested = false;
    {
        std::lock_guard<std::mutex> lock(g_state.mu);
        g_state.busy = true;
        g_state.finished = false;
        g_state.failed = false;
        g_state.overallProgress = 0.0;
        g_state.speedMBps = 0.0;
        g_state.headline = "Preparing Hexa Studio installation…";
        g_state.subline = "Resolving fastest mirror and staging temporary workspace.";
    }
    notifyUi();

    const fs::path workDir = getTempWorkDir();
    std::vector<hexa::launcher::PackageSpec> queue;
    std::vector<size_t> rowIndices;
    {
        std::lock_guard<std::mutex> lock(g_state.mu);
        for (size_t i = 0; i < g_state.rows.size(); ++i) {
            auto& row = g_state.rows[i];
            if (row.spec.key == "soundbanks_core" && !g_state.includeSoundBanks) {
                row.status = PkgState::Skipped;
                row.detail = "Skipped by user selection";
                continue;
            }
            if (row.spec.key == "vcredist_x64" && isVcRedistX64Installed()) {
                row.status = PkgState::Done;
                row.detail = "Already installed";
                continue;
            }
            row.status = PkgState::Pending;
            queue.push_back(row.spec);
            rowIndices.push_back(i);
        }
    }
    notifyUi();

    const size_t totalSteps = (std::max)(size_t{1}, queue.size());
    bool allOk = true;

    for (size_t step = 0; step < queue.size(); ++step) {
        if (g_cancelRequested.load()) {
            allOk = false;
            break;
        }
        const auto& pkg = queue[step];
        const size_t rowIdx = rowIndices[step];
        const fs::path destFile = workDir / utf8ToWide(pkg.fileName);

        bool downloadedOk = false;
        std::string lastErr;
        std::string usedMirrorLabel;

        for (size_t mIdx = 0; mIdx < pkg.mirrors.size(); ++mIdx) {
            if (g_cancelRequested.load()) {
                lastErr = "Canceled by user.";
                break;
            }
            const auto& mirror = pkg.mirrors[mIdx];
            usedMirrorLabel = mirror.label;
            {
                std::lock_guard<std::mutex> lock(g_state.mu);
                auto& row = g_state.rows[rowIdx];
                row.status = PkgState::Downloading;
                row.activeMirror = mirror.label;
                row.detail = "Downloading from " + mirror.label + "…";
                g_state.activeMirrorLabel = mirror.label;
                g_state.headline = "Downloading " + pkg.name;
                g_state.subline = "Mirror " + std::to_string(mIdx + 1) + "/" + std::to_string(pkg.mirrors.size()) + ": " + mirror.label;
            }
            notifyUi();

            std::string actualSha;
            std::string err;
            const bool ok = winHttpFetchTextOrFile(
                mirror.url,
                nullptr,
                &destFile,
                pkg.bytes,
                pkg.sha256,
                actualSha,
                err,
                [rowIdx, step, totalSteps](std::uint64_t done, std::uint64_t total, double mbps) {
                    std::lock_guard<std::mutex> lock(g_state.mu);
                    auto& row = g_state.rows[rowIdx];
                    row.bytesDone = done;
                    if (total > 0) row.bytesTotal = total;
                    g_state.speedMBps = mbps;
                    const double stepFrac = (total > 0) ? (std::min)(0.9, (static_cast<double>(done) / static_cast<double>(total)) * 0.9) : 0.4;
                    g_state.overallProgress = (static_cast<double>(step) + stepFrac) / static_cast<double>(totalSteps);
                    notifyUi();
                });

            if (ok) {
                if (!verifyMagicHeader(destFile, pkg.kind, err)) {
                    std::error_code ec;
                    fs::remove(destFile, ec);
                    lastErr = err;
                    continue;
                }
                downloadedOk = true;
                break;
            }
            lastErr = err;
        }

        if (!downloadedOk) {
            std::lock_guard<std::mutex> lock(g_state.mu);
            auto& row = g_state.rows[rowIdx];
            row.status = PkgState::Failed;
            row.detail = lastErr.empty() ? "All mirrors failed." : lastErr;
            g_state.headline = "Installation paused — mirror download failed";
            g_state.subline = row.detail;
            allOk = false;
            break;
        }

        // Execute or extract verified package
        {
            std::lock_guard<std::mutex> lock(g_state.mu);
            auto& row = g_state.rows[rowIdx];
            row.status = PkgState::Installing;
            row.detail = (pkg.kind == "zip") ? "Extracting SoundBanks safely…" : "Running installer…";
            g_state.speedMBps = 0.0;
            g_state.headline = (pkg.kind == "zip") ? ("Extracting " + pkg.name) : ("Installing " + pkg.name);
            g_state.subline = (pkg.key == "flexasio")
                ? "Step 1 of Audio Setup: Registering FlexASIO ASIO driver before Hexa…"
                : ("Verified package from " + usedMirrorLabel);
            g_state.overallProgress = (static_cast<double>(step) + 0.92) / static_cast<double>(totalSteps);
        }
        notifyUi();

        std::string execErr;
        if (pkg.kind == "zip") {
            const fs::path sbDest = fs::path(getProgramDataDir()) / L"Hexa Studio" / L"SoundBanks";
            if (!extractSoundBankZipSafe(destFile, sbDest, execErr)) {
                std::lock_guard<std::mutex> lock(g_state.mu);
                g_state.rows[rowIdx].status = PkgState::Failed;
                g_state.rows[rowIdx].detail = execErr;
                g_state.headline = "SoundBank extraction failed";
                g_state.subline = execErr;
                allOk = false;
                break;
            }
        } else {
            DWORD exitCode = 1;
            if (!runExecutableWait(destFile, pkg.installArgs, exitCode, execErr)) {
                std::lock_guard<std::mutex> lock(g_state.mu);
                g_state.rows[rowIdx].status = PkgState::Failed;
                g_state.rows[rowIdx].detail = execErr;
                g_state.headline = "Installer launch failed";
                g_state.subline = execErr;
                allOk = false;
                break;
            }
            // VC++ returns 0 or 3010 (reboot pending) or 1638 (newer version already present)
            const bool acceptable = (exitCode == 0) || (pkg.key == "vcredist_x64" && (exitCode == 3010 || exitCode == 1638));
            if (!acceptable) {
                std::lock_guard<std::mutex> lock(g_state.mu);
                g_state.rows[rowIdx].status = PkgState::Failed;
                g_state.rows[rowIdx].detail = "Installer exited with code " + std::to_string(exitCode);
                g_state.headline = pkg.name + " exited with code " + std::to_string(exitCode);
                g_state.subline = "Check permissions or disk space and retry.";
                allOk = false;
                break;
            }
            if (pkg.key == "flexasio") {
                ensureStarterFlexAsioToml();
            }
        }

        // Remove temporary payload after install to keep %TEMP% clean
        std::error_code rmEc;
        fs::remove(destFile, rmEc);

        {
            std::lock_guard<std::mutex> lock(g_state.mu);
            auto& row = g_state.rows[rowIdx];
            row.status = PkgState::Done;
            row.detail = (pkg.key == "soundbanks_core")
                ? "Installed to ProgramData\\Hexa Studio\\SoundBanks"
                : "Installed cleanly";
            g_state.overallProgress = static_cast<double>(step + 1) / static_cast<double>(totalSteps);
        }
        notifyUi();
    }

    {
        std::lock_guard<std::mutex> lock(g_state.mu);
        g_state.busy = false;
        g_state.speedMBps = 0.0;
        if (allOk && !g_cancelRequested.load()) {
            g_state.finished = true;
            g_state.failed = false;
            g_state.overallProgress = 1.0;
            g_state.installedHexaPath = findInstalledHexaExe();
            g_state.headline = "Hexa Studio v" + g_state.version + " is ready";
            g_state.subline = "FlexASIO driver, runtime libraries, and Hexa Studio installed cleanly.";
        } else {
            g_state.finished = false;
            g_state.failed = true;
            if (g_cancelRequested.load()) {
                g_state.headline = "Installation canceled";
                g_state.subline = "You can retry or switch to another fork mirror anytime.";
            }
        }
    }
    notifyUi();
}

Gdiplus::Color colHex(BYTE r, BYTE g, BYTE b, BYTE a = 255) {
    return Gdiplus::Color(a, r, g, b);
}

void drawRoundedRect(Gdiplus::Graphics& g, float x, float y, float w, float h, float r, const Gdiplus::Brush* fill, const Gdiplus::Pen* stroke) {
    Gdiplus::GraphicsPath path;
    const float d = r * 2.0f;
    path.AddArc(x, y, d, d, 180, 90);
    path.AddArc(x + w - d, y, d, d, 270, 90);
    path.AddArc(x + w - d, y + h - d, d, d, 0, 90);
    path.AddArc(x, y + h - d, d, d, 90, 90);
    path.CloseFigure();
    if (fill) g.FillPath(fill, &path);
    if (stroke) g.DrawPath(stroke, &path);
}

void drawHexaLogo(Gdiplus::Graphics& g, float cx, float cy, float radius) {
    std::array<Gdiplus::PointF, 6> pts{};
    for (int i = 0; i < 6; ++i) {
        const double ang = (static_cast<double>(i) * 60.0 - 90.0) * 3.14159265358979323846 / 180.0;
        pts[static_cast<size_t>(i)] = Gdiplus::PointF(
            cx + static_cast<float>(std::cos(ang)) * radius,
            cy + static_cast<float>(std::sin(ang)) * radius
        );
    }
    Gdiplus::LinearGradientBrush grad(
        Gdiplus::PointF(cx - radius, cy - radius),
        Gdiplus::PointF(cx + radius, cy + radius),
        colHex(11, 116, 255),
        colHex(50, 168, 194)
    );
    g.FillPolygon(&grad, pts.data(), 6);

    Gdiplus::Pen whitePen(colHex(248, 250, 252), 2.5f);
    whitePen.SetStartCap(Gdiplus::LineCapRound);
    whitePen.SetEndCap(Gdiplus::LineCapRound);
    const float hw = radius * 0.34f;
    const float hh = radius * 0.36f;
    g.DrawLine(&whitePen, cx - hw, cy - hh, cx - hw, cy + hh);
    g.DrawLine(&whitePen, cx + hw, cy - hh, cx + hw, cy + hh);
    g.DrawLine(&whitePen, cx - hw, cy, cx + hw, cy);
}

void paintLauncher(HWND hwnd, HDC hdc) {
    g_rcSoundBankCheck = { 0, 0, 0, 0 };
    RECT rcClient{};
    GetClientRect(hwnd, &rcClient);
    const int w = rcClient.right - rcClient.left;
    const int h = rcClient.bottom - rcClient.top;
    if (w <= 0 || h <= 0) return;

    HDC memDc = CreateCompatibleDC(hdc);
    HBITMAP memBmp = CreateCompatibleBitmap(hdc, w, h);
    HGDIOBJ oldBmp = SelectObject(memDc, memBmp);

    {
        Gdiplus::Graphics g(memDc);
        g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
        g.SetTextRenderingHint(Gdiplus::TextRenderingHintClearTypeGridFit);

        // Obsidian DAW background
        Gdiplus::SolidBrush bgBrush(colHex(11, 13, 17));
        g.FillRectangle(&bgBrush, 0, 0, w, h);

        Gdiplus::FontFamily sans(L"Segoe UI");
        Gdiplus::FontFamily mono(L"Consolas");
        Gdiplus::Font fTitle(&sans, 17.5f, Gdiplus::FontStyleBold, Gdiplus::UnitPixel);
        Gdiplus::Font fSub(&sans, 12.0f, Gdiplus::FontStyleRegular, Gdiplus::UnitPixel);
        Gdiplus::Font fRowTitle(&sans, 13.0f, Gdiplus::FontStyleBold, Gdiplus::UnitPixel);
        Gdiplus::Font fRowDesc(&sans, 11.5f, Gdiplus::FontStyleRegular, Gdiplus::UnitPixel);
        Gdiplus::Font fMono(&mono, 11.5f, Gdiplus::FontStyleRegular, Gdiplus::UnitPixel);
        Gdiplus::Font fBtn(&sans, 13.0f, Gdiplus::FontStyleBold, Gdiplus::UnitPixel);

        Gdiplus::SolidBrush textPrimary(colHex(241, 244, 249));
        Gdiplus::SolidBrush textSecondary(colHex(159, 170, 189));
        Gdiplus::SolidBrush textMuted(colHex(114, 125, 145));
        Gdiplus::SolidBrush textAccent(colHex(72, 186, 214));
        Gdiplus::SolidBrush textGreen(colHex(52, 179, 126));
        Gdiplus::SolidBrush textWarn(colHex(224, 159, 62));
        Gdiplus::SolidBrush textErr(colHex(239, 75, 83));

        LauncherUiState snap;
        {
            std::lock_guard<std::mutex> lock(g_state.mu);
            snap.manifestLoaded = g_state.manifestLoaded;
            snap.busy = g_state.busy;
            snap.finished = g_state.finished;
            snap.failed = g_state.failed;
            snap.includeSoundBanks = g_state.includeSoundBanks;
            snap.mirrorEditing = g_state.mirrorEditing;
            snap.version = g_state.version;
            snap.sourceLabel = g_state.sourceLabel;
            snap.activeMirrorLabel = g_state.activeMirrorLabel;
            snap.headline = g_state.headline;
            snap.subline = g_state.subline;
            snap.overallProgress = g_state.overallProgress;
            snap.speedMBps = g_state.speedMBps;
            snap.rows = g_state.rows;
        }

        // Top header bar
        drawHexaLogo(g, 42.0f, 40.0f, 18.0f);
        const std::wstring titleW = L"Hexa Studio Installer  v" + utf8ToWide(snap.version);
        g.DrawString(titleW.c_str(), -1, &fTitle, Gdiplus::PointF(72.0f, 22.0f), &textPrimary);
        const std::wstring subW = utf8ToWide(snap.subline);
        g.DrawString(subW.c_str(), -1, &fSub, Gdiplus::PointF(72.0f, 45.0f), &textMuted);

        // Edit / Fork Mirror button on top right
        g_rcEditMirrorBtn = { w - 168, 22, w - 24, 50 };
        Gdiplus::SolidBrush surfaceBrush(colHex(22, 26, 35));
        Gdiplus::SolidBrush hoverSurfaceBrush(colHex(31, 37, 49));
        Gdiplus::Pen borderPen(colHex(45, 52, 68), 1.0f);
        drawRoundedRect(g,
                        static_cast<float>(g_rcEditMirrorBtn.left),
                        static_cast<float>(g_rcEditMirrorBtn.top),
                        static_cast<float>(g_rcEditMirrorBtn.right - g_rcEditMirrorBtn.left),
                        static_cast<float>(g_rcEditMirrorBtn.bottom - g_rcEditMirrorBtn.top),
                        6.0f,
                        g_hoveredZone == 2 ? &hoverSurfaceBrush : &surfaceBrush,
                        &borderPen);
        Gdiplus::StringFormat sfCenter;
        sfCenter.SetAlignment(Gdiplus::StringAlignmentCenter);
        sfCenter.SetLineAlignment(Gdiplus::StringAlignmentCenter);
        const wchar_t* editMirrorTxt = snap.mirrorEditing ? L"Hide Fork Mirror" : L"Fork / Mirror URL";
        g.DrawString(editMirrorTxt,
                     -1,
                     &fSub,
                     Gdiplus::RectF(static_cast<float>(g_rcEditMirrorBtn.left),
                                    static_cast<float>(g_rcEditMirrorBtn.top),
                                    static_cast<float>(g_rcEditMirrorBtn.right - g_rcEditMirrorBtn.left),
                                    static_cast<float>(g_rcEditMirrorBtn.bottom - g_rcEditMirrorBtn.top)),
                     &sfCenter,
                     &textSecondary);

        int yCursor = 74;

        // Optional inline fork mirror bar
        if (snap.mirrorEditing) {
            drawRoundedRect(g, 24.0f, static_cast<float>(yCursor), static_cast<float>(w - 48), 44.0f, 8.0f, &surfaceBrush, &borderPen);
            g_rcLoadMirrorBtn = { w - 116, yCursor + 7, w - 32, yCursor + 37 };
            drawRoundedRect(g,
                            static_cast<float>(g_rcLoadMirrorBtn.left),
                            static_cast<float>(g_rcLoadMirrorBtn.top),
                            static_cast<float>(g_rcLoadMirrorBtn.right - g_rcLoadMirrorBtn.left),
                            30.0f,
                            5.0f,
                            g_hoveredZone == 3 ? &hoverSurfaceBrush : &surfaceBrush,
                            &borderPen);
            g.DrawString(L"Load",
                         -1,
                         &fSub,
                         Gdiplus::RectF(static_cast<float>(g_rcLoadMirrorBtn.left),
                                        static_cast<float>(g_rcLoadMirrorBtn.top),
                                        static_cast<float>(g_rcLoadMirrorBtn.right - g_rcLoadMirrorBtn.left),
                                        30.0f),
                         &sfCenter,
                         &textAccent);
            yCursor += 56;
        } else {
            g_rcLoadMirrorBtn = { 0, 0, 0, 0 };
        }

        // Package list panel
        const int rowH = 66;
        const int panelH = (std::max)(220, static_cast<int>(snap.rows.size()) * rowH + 16);
        Gdiplus::SolidBrush panelBrush(colHex(18, 21, 28));
        drawRoundedRect(g, 24.0f, static_cast<float>(yCursor), static_cast<float>(w - 48), static_cast<float>(panelH), 10.0f, &panelBrush, &borderPen);

        for (size_t i = 0; i < snap.rows.size(); ++i) {
            const auto& row = snap.rows[i];
            const float rx = 36.0f;
            const float ry = static_cast<float>(yCursor + 10 + static_cast<int>(i) * rowH);
            const float rw = static_cast<float>(w - 72);

            if (i > 0) {
                Gdiplus::Pen dividerPen(colHex(32, 37, 48), 1.0f);
                g.DrawLine(&dividerPen, rx, ry - 4.0f, rx + rw, ry - 4.0f);
            }

            // Optional checkbox for SoundBanks row
            float titleX = rx + 24.0f;
            if (row.spec.key == "soundbanks_core") {
                g_rcSoundBankCheck = { static_cast<int>(rx), static_cast<int>(ry + 8), static_cast<int>(rx + 18), static_cast<int>(ry + 26) };
                Gdiplus::Pen chkPen(snap.includeSoundBanks ? colHex(50, 168, 194) : colHex(90, 100, 120), 1.5f);
                Gdiplus::SolidBrush chkFill(snap.includeSoundBanks ? colHex(11, 116, 255) : colHex(15, 18, 24));
                drawRoundedRect(g, rx, ry + 8.0f, 16.0f, 16.0f, 3.0f, &chkFill, &chkPen);
                if (snap.includeSoundBanks) {
                    Gdiplus::Pen markPen(colHex(255, 255, 255), 2.0f);
                    g.DrawLine(&markPen, rx + 3.5f, ry + 16.0f, rx + 6.8f, ry + 19.5f);
                    g.DrawLine(&markPen, rx + 6.8f, ry + 19.5f, rx + 12.5f, ry + 12.5f);
                }
            } else {
                // Step badge number
                Gdiplus::SolidBrush stepFill(colHex(25, 31, 42));
                drawRoundedRect(g, rx, ry + 7.0f, 18.0f, 18.0f, 4.0f, &stepFill, &borderPen);
                const std::wstring stepNum = std::to_wstring(i + 1);
                g.DrawString(stepNum.c_str(), -1, &fMono, Gdiplus::RectF(rx, ry + 7.0f, 18.0f, 18.0f), &sfCenter, &textSecondary);
            }

            const std::wstring rowName = utf8ToWide(row.spec.name);
            g.DrawString(rowName.c_str(), -1, &fRowTitle, Gdiplus::PointF(titleX, ry + 4.0f), &textPrimary);

            const std::wstring rowDetail = utf8ToWide(row.detail + (row.activeMirror.empty() ? "" : ("  [" + row.activeMirror + "]")));
            g.DrawString(rowDetail.c_str(), -1, &fRowDesc, Gdiplus::PointF(titleX, ry + 26.0f), &textMuted);

            // Right-aligned status + size
            std::string statusTxt = "Pending";
            Gdiplus::SolidBrush* statusBrush = &textSecondary;
            switch (row.status) {
                case PkgState::AlreadyReady: statusTxt = "Ready"; statusBrush = &textGreen; break;
                case PkgState::Downloading:
                    statusTxt = (row.bytesTotal > 0)
                        ? (hexa::launcher::formatBytes(row.bytesDone) + " / " + hexa::launcher::formatBytes(row.bytesTotal))
                        : hexa::launcher::formatBytes(row.bytesDone);
                    statusBrush = &textAccent;
                    break;
                case PkgState::Verifying: statusTxt = "Verifying"; statusBrush = &textAccent; break;
                case PkgState::Installing: statusTxt = "Installing…"; statusBrush = &textWarn; break;
                case PkgState::Done: statusTxt = "Installed"; statusBrush = &textGreen; break;
                case PkgState::Skipped: statusTxt = "Optional (Off)"; statusBrush = &textMuted; break;
                case PkgState::Failed: statusTxt = "Failed"; statusBrush = &textErr; break;
                default:
                    statusTxt = row.bytesTotal > 0 ? hexa::launcher::formatBytes(row.bytesTotal) : "Queued";
                    break;
            }
            Gdiplus::StringFormat sfRight;
            sfRight.SetAlignment(Gdiplus::StringAlignmentFar);
            const std::wstring statusW = utf8ToWide(statusTxt);
            g.DrawString(statusW.c_str(), -1, &fMono, Gdiplus::RectF(rx + rw - 190.0f, ry + 6.0f, 190.0f, 22.0f), &sfRight, statusBrush);
        }

        // Bottom telemetry + progress bar + action bar
        const int footerY = h - 108;
        const std::wstring headW = utf8ToWide(snap.headline);
        g.DrawString(headW.c_str(), -1, &fRowTitle, Gdiplus::PointF(24.0f, static_cast<float>(footerY)), &textPrimary);

        std::ostringstream statsOss;
        const int pct = static_cast<int>(std::round(snap.overallProgress * 100.0));
        statsOss << pct << "%";
        if (snap.busy && snap.speedMBps > 0.01) {
            statsOss << "   " << std::fixed << std::setprecision(1) << snap.speedMBps << " MB/s";
        }
        Gdiplus::StringFormat sfRightStats;
        sfRightStats.SetAlignment(Gdiplus::StringAlignmentFar);
        const std::wstring statsW = utf8ToWide(statsOss.str());
        g.DrawString(statsW.c_str(), -1, &fMono, Gdiplus::RectF(static_cast<float>(w - 224), static_cast<float>(footerY), 200.0f, 20.0f), &sfRightStats, &textAccent);

        // Progress bar track
        const float barY = static_cast<float>(footerY + 26);
        const float barW = static_cast<float>(w - 48);
        Gdiplus::SolidBrush trackBrush(colHex(26, 30, 40));
        drawRoundedRect(g, 24.0f, barY, barW, 8.0f, 4.0f, &trackBrush, nullptr);
        if (snap.overallProgress > 0.005) {
            const float fillW = (std::max)(10.0f, barW * static_cast<float>(snap.overallProgress));
            Gdiplus::LinearGradientBrush fillGrad(
                Gdiplus::PointF(24.0f, barY),
                Gdiplus::PointF(24.0f + fillW, barY),
                colHex(11, 116, 255),
                colHex(50, 168, 194)
            );
            drawRoundedRect(g, 24.0f, barY, fillW, 8.0f, 4.0f, &fillGrad, nullptr);
        }

        // Primary CTA button (bottom right) & Mirror info (bottom left)
        const std::wstring mirrorFoot = utf8ToWide("Active Mirror: " + snap.activeMirrorLabel + "   •   MIT / Official Signed Runtime");
        g.DrawString(mirrorFoot.c_str(), -1, &fRowDesc, Gdiplus::PointF(24.0f, static_cast<float>(footerY + 56)), &textMuted);

        g_rcInstallBtn = { w - 208, footerY + 46, w - 24, footerY + 84 };
        const wchar_t* ctaText = L"Install Hexa Studio";
        if (snap.busy) ctaText = L"Cancel";
        else if (snap.finished) ctaText = L"Launch Hexa Studio";
        else if (snap.failed) ctaText = L"Retry Install";

        if (snap.busy) {
            Gdiplus::SolidBrush cancelFill(g_hoveredZone == 1 ? colHex(60, 32, 38) : colHex(42, 24, 29));
            Gdiplus::Pen cancelPen(colHex(239, 75, 83), 1.0f);
            drawRoundedRect(g, static_cast<float>(g_rcInstallBtn.left), static_cast<float>(g_rcInstallBtn.top), 184.0f, 38.0f, 7.0f, &cancelFill, &cancelPen);
            g.DrawString(ctaText,
                         -1,
                         &fBtn,
                         Gdiplus::RectF(static_cast<float>(g_rcInstallBtn.left), static_cast<float>(g_rcInstallBtn.top), 184.0f, 38.0f),
                         &sfCenter,
                         &textErr);
        } else {
            Gdiplus::LinearGradientBrush ctaGrad(
                Gdiplus::PointF(static_cast<float>(g_rcInstallBtn.left), static_cast<float>(g_rcInstallBtn.top)),
                Gdiplus::PointF(static_cast<float>(g_rcInstallBtn.right), static_cast<float>(g_rcInstallBtn.bottom)),
                g_hoveredZone == 1 ? colHex(28, 134, 255) : colHex(11, 116, 255),
                g_hoveredZone == 1 ? colHex(68, 186, 212) : colHex(50, 168, 194)
            );
            drawRoundedRect(g, static_cast<float>(g_rcInstallBtn.left), static_cast<float>(g_rcInstallBtn.top), 184.0f, 38.0f, 7.0f, &ctaGrad, nullptr);
            Gdiplus::SolidBrush whiteText(colHex(255, 255, 255));
            g.DrawString(ctaText,
                         -1,
                         &fBtn,
                         Gdiplus::RectF(static_cast<float>(g_rcInstallBtn.left), static_cast<float>(g_rcInstallBtn.top), 184.0f, 38.0f),
                         &sfCenter,
                         &whiteText);
        }
    }

    BitBlt(hdc, 0, 0, w, h, memDc, 0, 0, SRCCOPY);
    SelectObject(memDc, oldBmp);
    DeleteObject(memBmp);
    DeleteDC(memDc);
}

void syncEditControlVisibility(HWND hwnd) {
    if (!g_editMirror) return;
    RECT rcClient{};
    GetClientRect(hwnd, &rcClient);
    const int w = rcClient.right - rcClient.left;
    bool editing = false;
    std::string url;
    {
        std::lock_guard<std::mutex> lock(g_state.mu);
        editing = g_state.mirrorEditing;
        url = g_state.customManifestUrl;
    }
    if (editing) {
        MoveWindow(g_editMirror, 34, 83, (std::max)(120, w - 160), 26, TRUE);
        ShowWindow(g_editMirror, SW_SHOW);
        const std::wstring wurl = utf8ToWide(url);
        wchar_t cur[1024]{};
        GetWindowTextW(g_editMirror, cur, 1024);
        if (wcslen(cur) == 0 && !wurl.empty()) {
            SetWindowTextW(g_editMirror, wurl.c_str());
        }
    } else {
        ShowWindow(g_editMirror, SW_HIDE);
    }
}

LRESULT CALLBACK MainWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
        case WM_CREATE: {
            BOOL dark = TRUE;
            DwmSetWindowAttribute(hwnd, 20, &dark, sizeof(dark));
            g_editBgBrush = CreateSolidBrush(RGB(14, 17, 23));
            g_editFont = CreateFontW(-13, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET,
                                     OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY,
                                     FIXED_PITCH | FF_MODERN, L"Consolas");
            g_editMirror = CreateWindowExW(0,
                                           L"EDIT",
                                           L"",
                                           WS_CHILD | ES_AUTOHSCROLL,
                                           34, 83, 460, 26,
                                           hwnd,
                                           reinterpret_cast<HMENU>(static_cast<INT_PTR>(IDC_MIRROR_EDIT)),
                                           nullptr,
                                           nullptr);
            SendMessageW(g_editMirror, WM_SETFONT, reinterpret_cast<WPARAM>(g_editFont), TRUE);
            return 0;
        }
        case WM_CTLCOLOREDIT: {
            HDC hdcEdit = reinterpret_cast<HDC>(wParam);
            SetTextColor(hdcEdit, RGB(238, 242, 248));
            SetBkColor(hdcEdit, RGB(14, 17, 23));
            return reinterpret_cast<LRESULT>(g_editBgBrush);
        }
        case WM_ERASEBKGND:
            return 1;
        case WM_APP_REFRESH:
            syncEditControlVisibility(hwnd);
            InvalidateRect(hwnd, nullptr, FALSE);
            return 0;
        case WM_PAINT: {
            PAINTSTRUCT ps{};
            HDC hdc = BeginPaint(hwnd, &ps);
            paintLauncher(hwnd, hdc);
            EndPaint(hwnd, &ps);
            return 0;
        }
        case WM_MOUSEMOVE: {
            POINT pt{ GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam) };
            int nextHover = 0;
            if (PtInRect(&g_rcInstallBtn, pt)) nextHover = 1;
            else if (PtInRect(&g_rcEditMirrorBtn, pt)) nextHover = 2;
            else if (PtInRect(&g_rcLoadMirrorBtn, pt)) nextHover = 3;
            else if (PtInRect(&g_rcSoundBankCheck, pt)) nextHover = 4;
            if (nextHover != g_hoveredZone) {
                g_hoveredZone = nextHover;
                SetCursor(LoadCursorW(nullptr, nextHover ? IDC_HAND : IDC_ARROW));
                InvalidateRect(hwnd, nullptr, FALSE);
            }
            return 0;
        }
        case WM_LBUTTONDOWN: {
            POINT pt{ GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam) };
            if (PtInRect(&g_rcInstallBtn, pt)) {
                bool busy = false, finished = false;
                std::wstring launchPath;
                {
                    std::lock_guard<std::mutex> lock(g_state.mu);
                    busy = g_state.busy;
                    finished = g_state.finished;
                    launchPath = g_state.installedHexaPath;
                }
                if (busy) {
                    g_cancelRequested = true;
                } else if (finished) {
                    if (!launchPath.empty()) {
                        ShellExecuteW(nullptr, L"open", launchPath.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
                    }
                    PostQuitMessage(0);
                } else {
                    std::thread(runInstallWorker).detach();
                }
            } else if (PtInRect(&g_rcEditMirrorBtn, pt)) {
                bool busy = false;
                {
                    std::lock_guard<std::mutex> lock(g_state.mu);
                    busy = g_state.busy;
                    if (!busy) g_state.mirrorEditing = !g_state.mirrorEditing;
                }
                if (!busy) {
                    syncEditControlVisibility(hwnd);
                    InvalidateRect(hwnd, nullptr, FALSE);
                }
            } else if (PtInRect(&g_rcLoadMirrorBtn, pt)) {
                bool busy = false;
                {
                    std::lock_guard<std::mutex> lock(g_state.mu);
                    busy = g_state.busy;
                }
                if (!busy && g_editMirror) {
                    wchar_t buf[1024]{};
                    GetWindowTextW(g_editMirror, buf, 1024);
                    const std::string customUrl = hexa::launcher::trimAscii(wideToUtf8(buf));
                    if (!hexa::launcher::isSafeHttpsUrl(customUrl)) {
                        std::lock_guard<std::mutex> lock(g_state.mu);
                        g_state.headline = "Invalid fork mirror URL";
                        g_state.subline = "Enter a public https://.../mirrors.json URL.";
                        InvalidateRect(hwnd, nullptr, FALSE);
                    } else {
                        std::lock_guard<std::mutex> lock(g_state.mu);
                        g_state.customManifestUrl = customUrl;
                        g_state.headline = "Loading custom mirror manifest…";
                        g_state.subline = customUrl;
                        InvalidateRect(hwnd, nullptr, FALSE);
                        std::thread([customUrl]() {
                            const auto manifest = loadInitialManifest(customUrl);
                            applyManifestToState(manifest, true);
                            notifyUi();
                        }).detach();
                    }
                }
            } else if (PtInRect(&g_rcSoundBankCheck, pt)) {
                std::lock_guard<std::mutex> lock(g_state.mu);
                if (!g_state.busy && !g_state.finished) {
                    g_state.includeSoundBanks = !g_state.includeSoundBanks;
                    for (auto& r : g_state.rows) {
                        if (r.spec.key == "soundbanks_core") {
                            r.selected = g_state.includeSoundBanks;
                            r.status = r.selected ? PkgState::Pending : PkgState::Skipped;
                        }
                    }
                    InvalidateRect(hwnd, nullptr, FALSE);
                }
            }
            return 0;
        }
        case WM_DESTROY:
            g_cancelRequested = true;
            if (g_editFont) {
                DeleteObject(g_editFont);
                g_editFont = nullptr;
            }
            if (g_editBgBrush) {
                DeleteObject(g_editBgBrush);
                g_editBgBrush = nullptr;
            }
            PostQuitMessage(0);
            return 0;
        default:
            return DefWindowProcW(hwnd, msg, wParam, lParam);
    }
}

int runSelfTest() {
    hexa::launcher::ReleaseManifest manifest;
    std::string err;
    const bool parsed = hexa::launcher::parseManifestJson(HEXA_DEFAULT_MIRRORS_JSON, manifest, err);
    const std::string abcHash = sha256BufferHex("abc", 3);
    const bool hashOk = (abcHash == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const bool urlChecks =
        hexa::launcher::isSafeHttpsUrl("https://huggingface.co/datasets/HexaDAW/Hexa-Packages/resolve/main/mirrors.json") &&
        !hexa::launcher::isSafeHttpsUrl("http://huggingface.co/mirrors.json") &&
        !hexa::launcher::isSafeHttpsUrl("https://127.0.0.1/mirrors.json") &&
        !hexa::launcher::isSafeHttpsUrl("https://localhost/mirrors.json");

    const std::string jsonOut = std::string("{\"ok\":") + ((parsed && hashOk && urlChecks) ? "true" : "false")
        + ",\"version\":\"" + manifest.version + "\""
        + ",\"packages\":" + std::to_string(manifest.packages.size())
        + ",\"sha256SelfTest\":" + (hashOk ? "true" : "false")
        + ",\"urlGuardSelfTest\":" + (urlChecks ? "true" : "false")
        + "}\n";

    HANDLE hOut = GetStdHandle(STD_OUTPUT_HANDLE);
    if (hOut && hOut != INVALID_HANDLE_VALUE) {
        DWORD written = 0;
        WriteFile(hOut, jsonOut.data(), static_cast<DWORD>(jsonOut.size()), &written, nullptr);
    }
    return (parsed && hashOk && urlChecks) ? 0 : 1;
}

} // namespace

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR pCmdLine, int nCmdShow) {
    if (pCmdLine && wcsstr(pCmdLine, L"--self-test") != nullptr) {
        return runSelfTest();
    }

    SetProcessDPIAware();
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

    Gdiplus::GdiplusStartupInput gdiInput;
    ULONG_PTR gdiToken = 0;
    Gdiplus::GdiplusStartup(&gdiToken, &gdiInput, nullptr);

    // Seed immediate UI from embedded manifest before background network refresh
    {
        hexa::launcher::ReleaseManifest embedded;
        std::string err;
        hexa::launcher::parseManifestJson(HEXA_DEFAULT_MIRRORS_JSON, embedded, err, "Built-in Manifest");
        applyManifestToState(embedded, false);
    }

    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.style = CS_HREDRAW | CS_VREDRAW;
    wc.lpfnWndProc = MainWndProc;
    wc.hInstance = hInstance;
    wc.hIcon = LoadIconW(hInstance, MAKEINTRESOURCEW(1));
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.lpszClassName = L"HexaOnlineSetupWindow";
    RegisterClassExW(&wc);

    RECT wr{ 0, 0, WIN_W, WIN_H };
    const DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
    AdjustWindowRect(&wr, style, FALSE);
    const int winW = wr.right - wr.left;
    const int winH = wr.bottom - wr.top;
    const int posX = (GetSystemMetrics(SM_CXSCREEN) - winW) / 2;
    const int posY = (GetSystemMetrics(SM_CYSCREEN) - winH) / 2;

    g_hwnd = CreateWindowExW(0,
                             wc.lpszClassName,
                             L"Hexa Studio — Online Installer",
                             style,
                             posX, posY, winW, winH,
                             nullptr, nullptr, hInstance, nullptr);
    ShowWindow(g_hwnd, nCmdShow);
    UpdateWindow(g_hwnd);

    // Refresh remote mirrors.json in background so Hugging Face / custom sidecar forks resolve seamlessly
    std::thread([]() {
        const auto refreshed = loadInitialManifest();
        bool stillIdle = false;
        {
            std::lock_guard<std::mutex> lock(g_state.mu);
            stillIdle = !g_state.busy && !g_state.finished;
        }
        if (stillIdle) {
            applyManifestToState(refreshed, true);
            notifyUi();
        }
    }).detach();

    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    if (gdiToken) Gdiplus::GdiplusShutdown(gdiToken);
    CoUninitialize();
    return static_cast<int>(msg.wParam);
}

#endif
