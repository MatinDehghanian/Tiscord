fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let file = "src/screen/quartz/stream.m";
        println!("cargo:rerun-if-changed={file}");
        cc::Build::new()
            .file(file)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("screen_stream");
        // The desktop deployment target is macOS 12.0. ScreenCaptureKit starts at 12.3.
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
        println!("cargo:rustc-link-lib=framework=CoreMedia");
        println!("cargo:rustc-link-lib=framework=CoreVideo");
    }
    tauri_build::build()
}
