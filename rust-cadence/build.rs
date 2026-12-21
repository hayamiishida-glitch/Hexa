use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=hexa.exe.manifest");
    println!("cargo:rerun-if-changed=hexa.rc");

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os != "windows" {
        return;
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();

    if target_env == "msvc" {
        // Guarantee requireAdministrator UAC elevation via MSVC linker flags
        println!("cargo:rustc-link-arg-bins=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-bins=/MANIFESTUAC:level='requireAdministrator' uiAccess='false'");

        // Optionally compile VERSIONINFO from hexa.rc if rc.exe is available on PATH
        let res_path = out_dir.join("hexa.res");
        if let Ok(status) = Command::new("rc")
            .args([
                "/nologo",
                "/fo",
                res_path.to_str().expect("invalid OUT_DIR path"),
                "hexa.rc",
            ])
            .status()
        {
            if status.success() {
                println!("cargo:rustc-link-arg-bins={}", res_path.display());
            }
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
            println!("cargo:rustc-link-arg-bins={}", res_obj.display());
        }
        Ok(s) => {
            panic!("windres failed with status {s} while compiling hexa.rc");
        }
        Err(err) => {
            panic!("Could not find windres ({windres_bin}) to embed hexa.rc: {err}");
        }
    }
}
