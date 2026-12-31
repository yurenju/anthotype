use std::path::PathBuf;
use std::process::{Command, Output};

fn anthotype(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_anthotype"))
        .args(args)
        .output()
        .unwrap()
}

fn json(bytes: &[u8]) -> serde_json::Value {
    serde_json::from_slice(bytes)
        .unwrap_or_else(|e| panic!("{e}: {}", String::from_utf8_lossy(bytes)))
}

/// A path in this test's own folder, as a string for arguments.
fn temp(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    path.to_str().unwrap().to_string()
}

#[test]
fn rendered_chart_matches_the_reference() {
    let (rendered, reference) = (temp("chart.png"), temp("chart-reference.png"));
    let render = anthotype(&["render", "--chart", "--out", &rendered]);
    assert!(render.status.success(), "{render:?}");
    assert_eq!(json(&render.stdout)["width"], 192);
    anthotype(&["chart-reference", "--out", &reference]);

    let compare = anthotype(&["compare", &rendered, &reference, "--max", "0.6"]);
    assert!(compare.status.success(), "{compare:?}");
}

#[test]
fn compare_fails_on_a_wrong_patch_and_says_where() {
    let (good, bad, diff) = (temp("good.png"), temp("bad.png"), temp("diff.png"));
    anthotype(&["chart-reference", "--out", &good]);
    let mut image = image::open(&good).unwrap().to_rgba8();
    image.put_pixel(40, 5, image::Rgba([255, 0, 0, 255]));
    image.save(&bad).unwrap();
    // The folder may hold a difference image from an earlier run.
    let _ = std::fs::remove_file(&diff);

    let compare = anthotype(&["compare", &good, &bad, "--diff", &diff]);
    assert_eq!(compare.status.code(), Some(1));
    let report = json(&compare.stdout);
    assert_eq!(report["pass"], false);
    assert_eq!(report["result"]["maxAt"], serde_json::json!([40, 5]));
    assert_eq!(report["diff"], diff);
    let diff = image::open(&diff).unwrap().to_rgba8();
    assert_eq!(diff.get_pixel(40, 5).0, [255, 0, 0, 255]);
}

#[test]
fn bad_params_print_an_error_code() {
    let out = temp("unused.png");
    let render = anthotype(&["render", "--chart", "--params", "{}", "--out", &out]);
    assert_eq!(render.status.code(), Some(1));
    assert_eq!(json(&render.stderr)["code"], "PARAMS_INVALID");
}

fn sample(name: &str) -> String {
    format!("{}/../../samples/{name}", env!("CARGO_MANIFEST_DIR"))
}

#[test]
fn inspect_prints_what_the_file_says() {
    let inspect = anthotype(&["inspect", &sample("neutral.dng")]);
    let info = json(&inspect.stdout);
    assert_eq!(info["model"], "Synthetic");
    assert_eq!(info["asShot"]["source"], "neutral");
    // GRBG from the active area, which starts at an odd row and column.
    assert_eq!(info["cfa"], "GBRG");
}

#[test]
fn bad_files_print_an_error_code() {
    for (name, code) in [
        ("damaged.dng", "RAW_CORRUPT"),
        ("x-trans.dng", "RAW_SENSOR_UNSUPPORTED"),
        ("photo.avif", "IMAGE_UNSUPPORTED"),
    ] {
        let inspect = anthotype(&["inspect", &sample(name)]);
        assert_eq!(inspect.status.code(), Some(1));
        let stderr = String::from_utf8(inspect.stderr).unwrap();
        // rawler may print a crash message before.
        let error = json(stderr.lines().last().unwrap().as_bytes());
        assert_eq!(error["code"], code, "{name}");
        // The page can open this one.
        let is_avif = name.ends_with(".avif");
        assert_eq!(error["message"].as_str().unwrap().contains("page"), is_avif);
    }
}

/// `refusalOfDng` in web/src/import/exif.ts leaves such files out before it tries.
#[test]
fn a_dng_with_all_colors_at_every_place_is_refused() {
    let mut file = std::fs::read(sample("neutral.dng")).unwrap();
    // PhotometricInterpretation, from a mosaic (32803) to LinearRaw (34892).
    let tag = |value: u16| [&[6, 1, 3, 0, 1, 0, 0, 0], &value.to_le_bytes()[..]].concat();
    let at = file.windows(10).position(|w| w == tag(32803)).unwrap();
    file[at..at + 10].copy_from_slice(&tag(34892));
    let path = temp("linear.dng");
    std::fs::write(&path, file).unwrap();
    let inspect = anthotype(&["inspect", &path]);
    assert_eq!(json(&inspect.stderr)["code"], "RAW_SENSOR_UNSUPPORTED");
}

#[test]
fn dumped_stages_can_be_compared() {
    let render = |folder: &str, exposure: f64| {
        let params =
            format!(r#"{{"version":1,"exposure":{exposure},"whiteBalance":{{"mode":"asShot"}}}}"#);
        let (folder, file) = (temp(folder), sample("white-xy.dng"));
        let out = format!("{folder}/out.png");
        let result = anthotype(&[
            "render",
            &file,
            "--params",
            &params,
            "--dump-stages",
            &folder,
            "--out",
            &out,
        ]);
        assert!(result.status.success(), "{result:?}");
        assert_eq!(json(&result.stdout)["stages"].as_array().unwrap().len(), 22);
        folder
    };
    let (a, b) = (render("stages-a", 0.0), render("stages-b", 0.5));
    let same = |name: &str| {
        let [a, b] = [&a, &b].map(|folder| format!("{folder}/{name}.npy"));
        anthotype(&["compare-stage", &a, &b]).status.success()
    };
    // Only the steps from exposure on differ, which is how to find a culprit.
    assert!(same("05-demosaic"));
    assert!(same("11-local-gain"));
    assert!(!same("13-exposure"));
    assert!(!same("22-curve"));
}

#[test]
fn survey_reports_a_file_without_a_stored_picture() {
    let survey = anthotype(&["survey", &sample("gain-map.dng")]);
    let report = json(&survey.stdout);
    assert_eq!(
        (&report["width"], &report["height"]),
        (&96.into(), &64.into())
    );
    assert_eq!(report["whiteBalance"]["source"], "neutral");
    assert!(report["colorCast"].is_null());
}

#[test]
fn full_size_pictures_are_the_same_as_at_once() {
    let params = r#"{"version":1,"exposure":0.5,"whiteBalance":{"mode":"asShot"},"clarity":50,
        "crop":{"turns":1,"angle":4,"frame":{"x":0.5,"y":0.5,"width":0.7,"height":0.7}}}"#;
    let (parts, whole, stages) = (temp("parts.png"), temp("whole.png"), temp("whole-stages"));
    let file = sample("look.dng");
    let render = ["render", file.as_str(), "--params", params, "--out"];
    let output = anthotype(&[&render[..], &[&parts]].concat());
    assert!(output.status.success(), "{output:?}");
    // This keeps the whole photo on the GPU.
    anthotype(&[&render[..], &[&whole, "--dump-stages", &stages]].concat());
    // Rounding to one step of the display.
    let compare = anthotype(&["compare", &parts, &whole, "--max", "1.5"]);
    assert!(compare.status.success(), "{compare:?}");
}

#[test]
fn pictures_can_be_inspected_and_rendered() {
    let picture = anthotype_samples::Picture {
        profile: Some(anthotype_samples::Profile::DisplayP3),
        orientation: 6,
        shot: true,
        ..Default::default()
    };
    for (name, file) in [
        ("photo.jpg", picture.to_jpeg()),
        ("photo.tif", picture.to_tiff()),
        ("photo.png", picture.to_png()),
        ("photo.webp", picture.to_webp()),
        ("photo.heic", anthotype_samples::heic::TILES.to_vec()),
    ] {
        let photo = temp(name);
        std::fs::write(&photo, file).unwrap();
        let info = json(&anthotype(&["inspect", &photo]).stdout);
        assert_eq!(info["model"], "Synthetic", "{name}");
        assert_eq!(info["color"]["profile"], "Display P3", "{name}");

        let out = temp("photo-out.png");
        let render = anthotype(&["render", &photo, "--out", &out]);
        assert!(render.status.success(), "{render:?}");
        // The file is on its side.
        let times = if name == "photo.heic" { 2 } else { 1 };
        let size = image::image_dimensions(&out).unwrap();
        assert_eq!(size, (64 * times, 96 * times), "{name}");
    }
}
