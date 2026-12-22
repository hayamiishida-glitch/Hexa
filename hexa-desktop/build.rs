use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=hexa.exe.manifest");
    println!("cargo:rerun-if-changed=hexa.rc");
    println!("cargo:rerun-if-changed=assets/hexa.ico");

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os != "windows" {
        return;
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();

    if target_env == "msvc" {
        let res_path = out_dir.join("hexa.res");
        let rc_bin = find_msvc_rc().unwrap_or_else(|| PathBuf::from("rc"));
        let res_compiled = Command::new(&rc_bin)
            .args([
                "/nologo",
                "/fo",
                res_path.to_str().expect("invalid OUT_DIR path"),
                "hexa.rc",
            ])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        if res_compiled {
            // hexa.rc already embeds 1 24 "hexa.exe.manifest" and VERSIONINFO;
            // disable MSVC auto-manifest generation to prevent CVT1100 duplicate manifest errors.
            println!("cargo:rustc-link-arg-bin=hexa=/MANIFEST:NO");
            println!("cargo:rustc-link-arg-bin=hexa={}", res_path.display());
        } else {
            // Guarantee requireAdministrator UAC elevation even without rc.exe on PATH
            println!("cargo:rustc-link-arg-bin=hexa=/MANIFEST:EMBED");
            println!("cargo:rustc-link-arg-bin=hexa=/MANIFESTUAC:level='requireAdministrator'");
        }
        return;
    }

    // For MinGW/GNU Windows targets, compile hexa.rc with windres
    let res_obj = out_dir.join("hexa_resources.o");
    let windres_bin = env::var("WINDRES").unwrap_or_else(|_| {
        let arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
        if arch == "x86_64" {
            "x86_64-w64-mingw32-windres".to_string()
        } else {
            "windres".to_string()
        }
    });

    let status = Command::new(&windres_bin)
        .args([
            "hexa.rc",
            "-O",
            "coff",
            "-o",
            res_obj.to_str().expect("invalid OUT_DIR path"),
        ])
        .status()
        .or_else(|_| {
            Command::new("windres")
                .args([
                    "hexa.rc",
                    "-O",
                    "coff",
                    "-o",
                    res_obj.to_str().expect("invalid OUT_DIR path"),
                ])
                .status()
        });

    match status {
        Ok(s) if s.success() => {
            println!("cargo:rustc-link-arg-bin=hexa={}", res_obj.display());
        }
        Ok(s) => {
            panic!("windres failed with status {s} while compiling hexa.rc");
        }
        Err(err) => {
            panic!("Could not find windres ({windres_bin}) to embed hexa.rc: {err}");
        }
    }
}

fn find_msvc_rc() -> Option<PathBuf> {
    if let Ok(status) = Command::new("rc").arg("/?").output() {
        if status.status.success() || !status.stdout.is_empty() || !status.stderr.is_empty() {
            return Some(PathBuf::from("rc"));
        }
    }

    let arch_dir = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("x86") => "x86",
        Ok("aarch64") => "arm64",
        _ => "x64",
    };

    let kits_bin = PathBuf::from(r"C:\Program Files (x86)\Windows Kits\10\bin");
    let entries = std::fs::read_dir(kits_bin).ok()?;
    let mut candidates: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|e| e.path().join(arch_dir).join("rc.exe"))
        .filter(|p| p.is_file())
        .collect();
    candidates.sort();
    candidates.pop()
}
