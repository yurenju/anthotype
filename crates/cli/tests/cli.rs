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
