use anthotype_engine::chart::Chart;
use anthotype_engine::{Engine, Params, compare_rgba8};
use anthotype_frame::Error;
use clap::{Parser, Subcommand};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

/// Inspect, render and compare photos without a browser. Results are JSON on
/// stdout. Errors are JSON on stderr, with exit code 1.
#[derive(Parser)]
#[command(name = "anthotype", version)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Draw a photo to a PNG.
    Render {
        /// Draw the built-in test chart.
        #[arg(long, required = true)]
        chart: bool,
        /// Parameters as JSON, or the path of a JSON file.
        #[arg(long)]
        params: Option<String>,
        #[arg(long)]
        out: PathBuf,
    },
    /// Write the expected image of the test chart, without using the GPU.
    ChartReference {
        #[arg(long)]
        out: PathBuf,
    },
    /// Measure the color difference (CIEDE2000) of two images. Exits with 1
    /// when it is over a limit.
    Compare {
        a: PathBuf,
        b: PathBuf,
        #[arg(long, default_value_t = 2.0)]
        max: f64,
        #[arg(long, default_value_t = 0.5)]
        mean: f64,
        /// Where to write the difference image. Defaults to `out/diff.png`.
        #[arg(long, default_value = "out/diff.png")]
        diff: PathBuf,
    },
}

/// Either an engine error or a plain message about files and arguments.
enum Failure {
    Engine(Error),
    Message(String),
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self::Engine(error)
    }
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self::Message(message)
    }
}

type CliResult<T> = Result<T, Failure>;

fn main() -> ExitCode {
    match run(Cli::parse().command) {
        Ok(code) => code,
        Err(failure) => {
            match failure {
                Failure::Engine(error) => eprintln!("{}", error.to_json()),
                Failure::Message(message) => eprintln!("{}", json!({ "message": message })),
            }
            ExitCode::FAILURE
        }
    }
}

fn run(command: Command) -> CliResult<ExitCode> {
    match command {
        Command::Render { params, out, .. } => pollster::block_on(render(params, &out))?,
        Command::ChartReference { out } => {
            let chart = Chart::load();
            write_png(&out, chart.size(), &chart.reference_rgba8())?;
        }
        Command::Compare {
            a,
            b,
            max,
            mean,
            diff,
        } => return compare(&a, &b, max, mean, &diff),
    }
    Ok(ExitCode::SUCCESS)
}

async fn render(params: Option<String>, out: &Path) -> CliResult<()> {
    let params = read_params(params)?;
    let mut engine = Engine::headless().await?;
    engine.load_chart()?;
    engine.set_params(params);
    let image = engine.read_pixels().await?;
    write_png(out, (image.width, image.height), &image.pixels)?;
    let report = json!({
        "out": out,
        "width": image.width,
        "height": image.height,
        "gpu": engine.info(),
    });
    println!("{report}");
    Ok(())
}

fn read_params(argument: Option<String>) -> CliResult<Params> {
    let Some(argument) = argument else {
        return Ok(Params::default());
    };
    let json = if argument.trim_start().starts_with('{') {
        argument
    } else {
        std::fs::read_to_string(&argument).map_err(|e| format!("{argument}: {e}"))?
    };
    Ok(Params::from_json(&json)?)
}

fn compare(a: &Path, b: &Path, max: f64, mean: f64, diff: &Path) -> CliResult<ExitCode> {
    let (image_a, image_b) = (read_image(a)?, read_image(b)?);
    if image_a.dimensions() != image_b.dimensions() {
        let (size_a, size_b) = (image_a.dimensions(), image_b.dimensions());
        return Err(format!("sizes differ: {size_a:?} and {size_b:?}").into());
    }
    let result = compare_rgba8(&image_a, &image_b, image_a.width());
    let pass = result.max_delta_e <= max && result.mean_delta_e <= mean;
    let mut report = json!({
        "pass": pass,
        "result": result,
        "limits": { "maxDeltaE": max, "meanDeltaE": mean },
    });
    if !pass {
        write_png(diff, image_a.dimensions(), &result.diff_rgba8)?;
        report["diff"] = json!(diff);
    }
    println!("{report}");
    Ok(if pass {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    })
}

fn read_image(path: &Path) -> CliResult<image::RgbaImage> {
    let image = image::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(image.to_rgba8())
}

fn write_png(path: &Path, (width, height): (u32, u32), rgba8: &[u8]) -> CliResult<()> {
    let failed = |e: &dyn std::fmt::Display| format!("{}: {e}", path.display());
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| failed(&e))?;
    }
    image::save_buffer(path, rgba8, width, height, image::ColorType::Rgba8)
        .map_err(|e| failed(&e))?;
    Ok(())
}
