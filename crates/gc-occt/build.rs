//! Compiles the C++ shim in `cpp/` and links OCCT dynamically (LGPL: the
//! shared libraries are used as-is, never statically linked).
//!
//! Environment overrides: `OCCT_INCLUDE_DIR` (default `/usr/include/opencascade`)
//! and `OCCT_LIB_DIR` (default: the system linker search path).
//!
//! Builds against OCCT 7.6 (Debian's packages) and 7.8 or later (7.9.3 is
//! the target): 7.8 merged the STEP and IGES toolkits into one per format,
//! so the version in `Standard_Version.hxx` picks the data-exchange libraries.

/// Toolkits every supported version has.
const OCCT_LIBS: &[&str] = &[
    "TKernel",
    "TKMath",
    "TKG2d",
    "TKG3d",
    "TKGeomBase",
    "TKGeomAlgo",
    "TKBRep",
    "TKTopAlgo",
    "TKPrim",
    "TKBO",
    "TKBool",
    "TKFillet",
    "TKOffset",
    "TKFeat",
    "TKShHealing",
    "TKMesh",
    "TKHLR",
    "TKXSBase",
    "TKXCAF",
    "TKLCAF",
    "TKCAF",
    "TKCDF",
];

/// STEP and IGES before 7.8.
const DE_LIBS_7_6: &[&str] = &[
    "TKSTEP",
    "TKSTEPBase",
    "TKSTEPAttr",
    "TKSTEP209",
    "TKIGES",
    "TKXDESTEP",
    "TKXDEIGES",
];
/// STEP and IGES from 7.8: one toolkit per format, on the shared TKDE.
const DE_LIBS_7_8: &[&str] = &["TKDE", "TKDESTEP", "TKDEIGES"];

/// `(major, minor)` from the headers' `Standard_Version.hxx`.
fn occt_version(include: &str) -> (u32, u32) {
    let path = std::path::Path::new(include).join("Standard_Version.hxx");
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("cannot read {}: {e} (set OCCT_INCLUDE_DIR)", path.display()));
    let field = |name: &str| -> u32 {
        text.lines()
            .find_map(|l| {
                let mut w = l.split_whitespace();
                (w.next() == Some("#define") && w.next() == Some(name))
                    .then(|| w.next().and_then(|v| v.parse().ok()))
                    .flatten()
            })
            .unwrap_or_else(|| panic!("no {name} in {}", path.display()))
    };
    (field("OCC_VERSION_MAJOR"), field("OCC_VERSION_MINOR"))
}

const SOURCES: &[&str] = &[
    "cpp/shape.cpp",
    "cpp/ops.cpp",
    "cpp/mesh.cpp",
    "cpp/io.cpp",
    "cpp/xde.cpp",
    "cpp/curves.cpp",
    "cpp/direct.cpp",    // R7-D
    "cpp/surfaces.cpp",  // R7-A
    "cpp/surfacing.cpp", // blend, match, fair, Coons boundary
    "cpp/sheet.cpp",     // R7-B: sheet metal
    "cpp/form.cpp",      // R7-E
    "cpp/analysis.cpp",  // R7-F
    "cpp/pmi.cpp",       // R7-F
    "cpp/threads.cpp",   // R8-B: modeled threads
    "cpp/deform.cpp",    // free-form deform
    // Thin extrude, revolve and sweep walls; twisted and scaled sweeps.
    "cpp/thin.cpp",
    "cpp/sweep_law.cpp",
    "cpp/check.cpp",
    "cpp/queries.cpp",
    "cpp/platform_features.cpp",
];

fn main() {
    println!("cargo:rerun-if-changed=src/ffi.rs");
    println!("cargo:rerun-if-changed=cpp/gc_occt.h");
    println!("cargo:rerun-if-changed=cpp/internal.h");
    for s in SOURCES {
        println!("cargo:rerun-if-changed={s}");
    }
    println!("cargo:rerun-if-env-changed=OCCT_INCLUDE_DIR");
    println!("cargo:rerun-if-env-changed=OCCT_LIB_DIR");

    // Server-only crate: on wasm it compiles to an empty library.
    if std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("wasm32") {
        return;
    }

    let include =
        std::env::var("OCCT_INCLUDE_DIR").unwrap_or_else(|_| "/usr/include/opencascade".into());
    let version = occt_version(&include);
    println!("cargo:rerun-if-changed={include}/Standard_Version.hxx");
    let mut build = cxx_build::bridge("src/ffi.rs");
    build
        .files(SOURCES)
        .include(&include)
        .std("c++17")
        // OCCT headers are noisy; our own code is kept warning-clean.
        .flag_if_supported("-Wno-unused-parameter")
        .flag_if_supported("-Wno-deprecated-declarations")
        .flag_if_supported("-Wno-deprecated-copy")
        .flag_if_supported("-Wno-ignored-qualifiers")
        .flag_if_supported("-Wno-class-memaccess");
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        build
            .flag("/EHsc")
            .define("_USE_MATH_DEFINES", None)
            .define("NOMINMAX", None);
    }
    build.compile("gc_occt_shim");

    if let Ok(dir) = std::env::var("OCCT_LIB_DIR") {
        println!("cargo:rustc-link-search=native={dir}");
    }
    let de = if version >= (7, 8) {
        DE_LIBS_7_8
    } else {
        DE_LIBS_7_6
    };
    for lib in OCCT_LIBS.iter().chain(de) {
        println!("cargo:rustc-link-lib=dylib={lib}");
    }
}
