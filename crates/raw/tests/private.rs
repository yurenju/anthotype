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
        let expected = match info.model.as_str() {
            "Pixel 10 Pro" => Some((4080, 3072)),
            "E-M5 Mark II" => Some((4640, 3472)),
            _ => None,
        };
        if let Some(size) = expected {
            assert_eq!((info.width, info.height), size, "{}", path.display());
        }
        count += 1;
    }
    assert!(count > 0, "{folder} is empty");
}
