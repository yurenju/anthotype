//! Real photos that must not be published. Set `ANTHOTYPE_PRIVATE_SAMPLES` to
//! a folder to run this; every file in it must decode.

#[test]
fn private_samples() {
    let Ok(folder) = std::env::var("ANTHOTYPE_PRIVATE_SAMPLES") else {
        println!("\nSKIPPED: private samples, ANTHOTYPE_PRIVATE_SAMPLES is not set");
        return;
    };
    let mut count = 0;
    for entry in std::fs::read_dir(&folder).unwrap() {
        let path = entry.unwrap().path();
        let info = anthotype_raw::decode(std::fs::read(&path).unwrap())
            .unwrap_or_else(|e| panic!("{}: {e}", path.display()))
            .info;
        // Phones store other sizes when zooming and at full resolution.
        if info.model == "E-M5 Mark II" {
            let size = (info.width, info.height);
            assert_eq!(size, (4640, 3472), "{}", path.display());
        }
        if info.model.starts_with("Pixel") {
            assert!(info.look.local_gain.is_some(), "{}", path.display());
            assert!(info.look.table.is_some(), "{}", path.display());
            assert_eq!(info.color.calibrations.len(), 3, "{}", path.display());
        }
        count += 1;
    }
    assert!(count > 0, "{folder} is empty");
}
