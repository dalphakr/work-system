use std::{env, path::PathBuf, process::Command};

fn compile_speech(native: &mut cc::Build) {
    let sources = [
        "native/WorkSystemSpeech.swift",
        "native/WorkspaceSpeech.swift",
        "native/RecordingVault.swift",
    ];
    for file in sources {
        println!("cargo:rerun-if-changed={file}");
    }
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        _ => panic!("Unsupported Mac architecture"),
    };
    let swift = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .expect("Find the Swift compiler");
    assert!(swift.status.success());
    let compiler = PathBuf::from(String::from_utf8(swift.stdout).unwrap().trim());
    let libraries = compiler.parent().unwrap().join("../lib/swift/macosx");
    let object = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("speech.o");
    let status = Command::new(compiler)
        .args(["-parse-as-library", "-whole-module-optimization", "-O"])
        .arg("-target")
        .arg(format!("{arch}-apple-macosx15.0"))
        .args(sources)
        .args(["-emit-object", "-o"])
        .arg(&object)
        .status()
        .expect("Compile local speech recognition");
    assert!(status.success(), "Swift compilation failed");
    native.object(object);
    println!("cargo:rustc-link-search=native={}", libraries.display());
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    println!("cargo:rustc-link-lib=framework=Speech");
    println!("cargo:rustc-link-lib=framework=CryptoKit");
    println!("cargo:rustc-link-lib=sqlite3");
}

fn main() {
    println!("cargo:rerun-if-env-changed=WORK_SYSTEM_RELEASE_BUILD");
    println!("cargo:rerun-if-changed=src/notifications.m");
    println!("cargo:rerun-if-changed=src/credentials.m");
    println!("cargo:rerun-if-changed=src/termination.m");
    println!("cargo:rerun-if-changed=src/frame_pages.m");
    println!("cargo:rerun-if-changed=src/printing.m");
    println!("cargo:rerun-if-changed=src/transcription.m");
    println!("cargo:rerun-if-changed=src/meeting_audio.h");
    println!("cargo:rerun-if-changed=src/meeting_audio.m");
    println!("cargo:rerun-if-changed=src/meeting_sources.m");
    println!("cargo:rustc-link-lib=framework=AVFoundation");
    println!("cargo:rustc-link-lib=framework=CoreAudio");
    println!("cargo:rustc-link-lib=framework=PDFKit");
    println!("cargo:rustc-link-lib=framework=ImageIO");
    println!("cargo:rustc-link-lib=framework=WebKit");
    println!("cargo:rustc-link-lib=framework=QuartzCore");
    println!("cargo:rustc-link-lib=framework=Security");
    println!("cargo:rustc-link-lib=framework=LocalAuthentication");
    println!("cargo:rerun-if-env-changed=WORK_SYSTEM_CREDENTIAL_CERTIFICATE");
    println!("cargo:rerun-if-env-changed=WORK_SYSTEM_CREDENTIAL_TEAM");
    println!("cargo:rerun-if-changed=credentials/protocol.h");
    println!("cargo:rerun-if-changed=credentials/client.m");
    println!("cargo:rerun-if-changed=credentials/developer-id.h");
    println!("cargo:rerun-if-changed=credentials/developer-id-client.m");
    println!("cargo:rerun-if-env-changed=WORK_SYSTEM_INTEGRATED_BUILD");
    let mut native = cc::Build::new();
    compile_speech(&mut native);
    if std::env::var("WORK_SYSTEM_INTEGRATED_BUILD").as_deref() == Ok("1") {
        native.define("WS_CLIENT_ID", "\"app.work-system.integrated\"");
    }
    let certificate = std::env::var("WORK_SYSTEM_CREDENTIAL_CERTIFICATE").unwrap_or_default();
    let team = std::env::var("WORK_SYSTEM_CREDENTIAL_TEAM").unwrap_or_default();
    if !team.is_empty() {
        assert!(team.len() == 10 && team.bytes().all(|b| b.is_ascii_alphanumeric()));
        native
            .file("credentials/developer-id-client.m")
            .define("WS_TEAM_ID", format!("\"{team}\"").as_str());
    } else if certificate.is_empty() {
        native.file("src/credentials.m");
    } else {
        assert!(certificate.len() == 40 && certificate.bytes().all(|b| b.is_ascii_hexdigit()));
        native
            .file("credentials/client.m")
            .define("WS_CERTIFICATE", format!("\"{certificate}\"").as_str());
    }
    native
        .file("src/notifications.m")
        .file("src/termination.m")
        .file("src/frame_pages.m")
        .file("src/printing.m")
        .file("src/meeting_sources.m")
        .file("src/meeting_audio.m")
        .file("src/transcription.m")
        .flag("-fobjc-arc")
        .flag("-fblocks")
        .compile("work_system_notifications");
    println!("cargo:rustc-link-lib=framework=UserNotifications");
    println!("cargo:rustc-link-lib=framework=AppKit");
    let commands = tauri_build::AppManifest::new().commands(&[
        "connect",
        "download_update_installer",
        "update_state",
        "update_restart",
        "update_exit_seen",
        "update_exit_answer",
        "registration_list",
        "unread_snapshot",
        "integrated_host_ticket",
        "embedded_status",
        "embedded_origin",
        "embedded_retry",
        "embedded_restart",
        "embedded_open_log",
        "embedded_shown",
        "manage_registrations",
        "back_to_workspace",
        "count_local_work",
        "remove_if_unchanged",
        "select_registration",
        "update_server_address",
        "resolve_address_link",
        "verify_workspace_origin",
        "open_add_workspace",
        "open_github",
        "discover",
        "choose_folder",
        "choose_harness_executable",
        "last_workspace",
        "take_received_addresses",
        "notification",
        "open_verification",
        "open_external",
    ]);
    // Resolve the registered permissions and embed the UI in one build step.
    let attributes = tauri_build::Attributes::new()
        .app_manifest(commands)
        .codegen(tauri_build::CodegenContext::new());
    tauri_build::try_build(attributes).expect("Could not configure the desktop application");
}
