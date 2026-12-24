#pragma once

#include <nlohmann/json.hpp>
#include "../generated_manifest.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <sstream>
#include <string>
#include <vector>

namespace hexa::launcher {

struct MirrorEntry {
    std::string id;
    std::string label;
    std::string url;
};

struct PackageSpec {
    std::string key;
    std::string name;
    std::string description;
    bool required = true;
    int installOrder = 100;
    std::string kind = "exe"; // exe | zip
    std::string fileName;
    std::string installArgs;
    std::uint64_t bytes = 0;
    std::string sha256;
    std::vector<MirrorEntry> mirrors;
};

struct ReleaseManifest {
    int schemaVersion = 1;
    std::string product = "Hexa Studio";
    std::string version = "1.0.0-beta.1";
    std::string channel = "alpha";
    std::string huggingfaceRepo;
    std::string githubRepo;
    std::vector<std::string> manifestUrls;
    std::vector<PackageSpec> packages;
    std::string sourceLabel = "Built-in Manifest";
};

inline std::string toLowerAscii(std::string s) {
    for (char& ch : s) {
        ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    }
    return s;
}

inline std::string trimAscii(const std::string& s) {
    size_t start = 0;
    while (start < s.size() && std::isspace(static_cast<unsigned char>(s[start]))) {
        ++start;
    }
    size_t end = s.size();
    while (end > start && std::isspace(static_cast<unsigned char>(s[end - 1]))) {
        --end;
    }
    return s.substr(start, end - start);
}

inline bool isHexSha256(const std::string& s) {
    if (s.size() != 64) return false;
    for (char c : s) {
        if (!std::isxdigit(static_cast<unsigned char>(c))) return false;
    }
    return true;
}

inline bool isPrivateOrLocalHost(const std::string& rawHost) {
    std::string host = toLowerAscii(trimAscii(rawHost));
    if (host.empty()) return true;
    if (host.front() == '[' && host.back() == ']') {
        host = host.substr(1, host.size() - 2);
    }
    const size_t colonPos = host.find(':');
    // Strip port if IPv4/hostname:port (not raw IPv6)
    if (colonPos != std::string::npos && host.find(':', colonPos + 1) == std::string::npos) {
        host = host.substr(0, colonPos);
    }

    if (host == "localhost" || host == "::1" || host == "::") return true;
    if (host.ends_with(".localhost") || host.ends_with(".local") || host.ends_with(".internal")) return true;
    if (host.rfind("fc", 0) == 0 || host.rfind("fd", 0) == 0 || host.rfind("fe80", 0) == 0) return true;

    // Check dotted-quad IPv4
    std::array<int, 4> octets{};
    int idx = 0;
    int val = 0;
    bool hasDigit = false;
    bool isIpv4 = true;
    for (size_t i = 0; i <= host.size(); ++i) {
        const char ch = (i < host.size()) ? host[i] : '.';
        if (std::isdigit(static_cast<unsigned char>(ch))) {
            hasDigit = true;
            val = val * 10 + (ch - '0');
            if (val > 255) {
                isIpv4 = false;
                break;
            }
        } else if (ch == '.') {
            if (!hasDigit || idx >= 4) {
                isIpv4 = false;
                break;
            }
            octets[static_cast<size_t>(idx++)] = val;
            val = 0;
            hasDigit = false;
        } else {
            isIpv4 = false;
            break;
        }
    }
    if (isIpv4 && idx == 4) {
        if (octets[0] == 0 || octets[0] == 10 || octets[0] == 127) return true;
        if (octets[0] == 169 && octets[1] == 254) return true;
        if (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31) return true;
        if (octets[0] == 192 && octets[1] == 168) return true;
        if (octets[0] >= 224) return true;
    }

    return false;
}

inline bool isSafeHttpsUrl(const std::string& rawUrl) {
    const std::string url = trimAscii(rawUrl);
    if (url.size() < 10) return false;
    for (unsigned char c : url) {
        if (c < 0x20 || c == 0x7f) return false;
    }
    if (toLowerAscii(url.substr(0, 8)) != "https://") return false;
    const size_t restStart = 8;
    const size_t slashPos = url.find('/', restStart);
    const std::string authority = (slashPos == std::string::npos)
        ? url.substr(restStart)
        : url.substr(restStart, slashPos - restStart);
    if (authority.empty() || authority.find('@') != std::string::npos) return false;
    return !isPrivateOrLocalHost(authority);
}

inline std::string sanitizeFileName(const std::string& rawName, const std::string& fallback = "package.bin") {
    std::filesystem::path p(rawName);
    std::string base = p.filename().string();
    std::string clean;
    clean.reserve(base.size());
    for (unsigned char c : base) {
        if (std::isalnum(c) || c == '.' || c == '-' || c == '_') {
            clean.push_back(static_cast<char>(c));
        }
    }
    if (clean.empty() || clean == "." || clean == "..") return fallback;
    return clean;
}

inline bool parseManifestJson(const std::string& jsonText,
                              ReleaseManifest& outManifest,
                              std::string& outError,
                              const std::string& sourceLabel = "Remote Mirror") {
    try {
        const nlohmann::json root = nlohmann::json::parse(jsonText);
        if (!root.is_object() || !root.contains("packages") || !root["packages"].is_object()) {
            outError = "Invalid mirrors.json: missing packages map.";
            return false;
        }

        ReleaseManifest parsed;
        parsed.schemaVersion = root.value("schemaVersion", 1);
        parsed.product = root.value("product", std::string("Hexa Studio"));
        parsed.version = root.value("version", std::string("1.0.0-beta.1"));
        parsed.channel = root.value("channel", std::string("alpha"));
        parsed.huggingfaceRepo = root.value("huggingfaceRepo", std::string(""));
        parsed.githubRepo = root.value("githubRepo", std::string(""));
        parsed.sourceLabel = sourceLabel;

        if (root.contains("manifestUrls") && root["manifestUrls"].is_array()) {
            for (const auto& item : root["manifestUrls"]) {
                if (item.is_string()) {
                    std::string u = trimAscii(item.get<std::string>());
                    if (isSafeHttpsUrl(u)) parsed.manifestUrls.push_back(u);
                }
            }
        }

        for (const auto& [key, pkgJson] : root["packages"].items()) {
            if (!pkgJson.is_object()) continue;
            PackageSpec pkg;
            pkg.key = key;
            pkg.name = pkgJson.value("name", key);
            pkg.description = pkgJson.value("description", std::string(""));
            pkg.required = pkgJson.value("required", true);
            pkg.installOrder = pkgJson.value("installOrder", 100);
            pkg.kind = pkgJson.value("kind", std::string("exe"));
            pkg.fileName = sanitizeFileName(pkgJson.value("fileName", key + ".bin"));
            pkg.installArgs = pkgJson.value("installArgs", std::string(""));
            pkg.bytes = pkgJson.value("bytes", std::uint64_t{0});
            pkg.sha256 = toLowerAscii(trimAscii(pkgJson.value("sha256", std::string(""))));
            if (!pkg.sha256.empty() && !isHexSha256(pkg.sha256)) {
                outError = "Invalid SHA-256 digest in mirrors.json for package: " + key;
                return false;
            }

            if (pkgJson.contains("mirrors") && pkgJson["mirrors"].is_array()) {
                for (const auto& m : pkgJson["mirrors"]) {
                    if (!m.is_object()) continue;
                    std::string url = trimAscii(m.value("url", std::string("")));
                    if (!isSafeHttpsUrl(url)) continue;
                    MirrorEntry entry;
                    entry.id = m.value("id", std::string("mirror"));
                    entry.label = m.value("label", std::string("HTTPS Mirror"));
                    entry.url = url;
                    pkg.mirrors.push_back(std::move(entry));
                }
            }

            if (!pkg.mirrors.empty()) {
                parsed.packages.push_back(std::move(pkg));
            }
        }

        if (parsed.packages.empty()) {
            outError = "No valid HTTPS packages found in mirrors.json.";
            return false;
        }

        std::sort(parsed.packages.begin(), parsed.packages.end(), [](const PackageSpec& a, const PackageSpec& b) {
            if (a.installOrder != b.installOrder) return a.installOrder < b.installOrder;
            return a.key < b.key;
        });

        outManifest = std::move(parsed);
        return true;
    } catch (const std::exception& ex) {
        outError = std::string("JSON parse error: ") + ex.what();
        return false;
    }
}

inline std::string formatBytes(std::uint64_t bytes) {
    std::ostringstream oss;
    if (bytes >= 1024ULL * 1024ULL * 1024ULL) {
        oss << std::fixed << std::setprecision(2) << (static_cast<double>(bytes) / (1024.0 * 1024.0 * 1024.0)) << " GB";
    } else if (bytes >= 1024ULL * 1024ULL) {
        oss << std::fixed << std::setprecision(1) << (static_cast<double>(bytes) / (1024.0 * 1024.0)) << " MB";
    } else if (bytes >= 1024ULL) {
        oss << std::fixed << std::setprecision(0) << (static_cast<double>(bytes) / 1024.0) << " KB";
    } else {
        oss << bytes << " B";
    }
    return oss.str();
}

} // namespace hexa::launcher
