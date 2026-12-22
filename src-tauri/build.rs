fn main() {
    let mut attributes = tauri_build::Attributes::new();

    // O tauri_build só embute o manifesto nos bins. O exe do `cargo test --lib` ficava sem o
    // Common Controls v6 e não abria (0xc0000139: o comctl32 v5 não tem TaskDialogIndirect).
    // Aqui o linker embute o mesmo manifesto em todos os alvos; o do Tauri sai para não duplicar.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap())
            .join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        attributes = attributes
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    }

    tauri_build::try_build(attributes).expect("falha no tauri_build");
}
