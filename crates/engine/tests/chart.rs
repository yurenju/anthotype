use anthotype_engine::chart::Chart;
use anthotype_engine::{Engine, compare_rgba8};

#[test]
fn chart_comes_out_as_defined() {
    let mut engine = pollster::block_on(Engine::headless()).unwrap();
    engine.load_chart().unwrap();
    let image = pollster::block_on(engine.read_pixels()).unwrap();
    let result = compare_rgba8(&image.pixels, &Chart::load().reference_rgba8(), image.width);
    // Half floats and 8-bit rounding may move a channel by one step, which is
    // below 0.6 for every patch.
    assert!(result.max_delta_e < 0.6, "{result:?}");
}
