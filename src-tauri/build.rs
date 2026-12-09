fn main() {
    #[cfg(target_os = "windows")]
    {
        let out_dir = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
        let ascii_icon = out_dir.join("app_icon.ico");
        let icon_bytes = include_bytes!("icons/icon.ico");
        std::fs::write(&ascii_icon, icon_bytes).expect("failed to write ascii icon.ico into OUT_DIR");
        println!("cargo:rerun-if-changed=icons/icon.ico");

        let windows = tauri_build::WindowsAttributes::new().window_icon_path(ascii_icon);
        let attrs = tauri_build::Attributes::new().windows_attributes(windows);
        if let Err(err) = tauri_build::try_build(attrs) {
            panic!("failed to run tauri-build: {err:#}");
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        tauri_build::build();
    }
}
