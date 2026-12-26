use std::path::Path;

/// `samples/` must hold what the generator writes. After changing it, run
/// `cargo run -p anthotype -- make-samples samples`.
#[test]
fn committed_samples_are_current() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../samples");
    for (name, expected) in anthotype_samples::files() {
        let actual = std::fs::read(folder.join(name)).unwrap_or_default();
        assert!(actual == expected, "samples/{name} is out of date");
    }
}
