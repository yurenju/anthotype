//! The `anthotype` command.

mod npy;

use anthotype_engine::chart::Chart;
use anthotype_engine::{Engine, FullSize, Params, Stage, StageImage, color_cast, compare_rgba8};
use anthotype_frame::{Error, PhotoFrame, PhotoInfo, RawFrame};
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
    /// Print what the decoder read from a photo as JSON.
    Inspect { file: PathBuf },
    /// Render a RAW and compare its overall color with the picture that the
    /// camera stored in the file. For `pnpm samples:report`.
    Survey { file: PathBuf },
    /// Draw a photo to a PNG.
    Render {
        #[arg(required_unless_present = "chart")]
        file: Option<PathBuf>,
        /// Draw the built-in test chart instead of a file.
        #[arg(long, conflicts_with = "file")]
        chart: bool,
        /// Longest side of the picture. The page uses 2560. All pixels when
        /// left out, computed part by part. Only with --dump-stages all at
        /// once, so the colors can differ a little.
        #[arg(long)]
        long_edge: Option<u32>,
        /// Also write the result of every processing step to this folder: an
        /// .npy file with 32-bit floats and a .png to look at. Those before the
        /// resizing are only for RAW.
        #[arg(long, conflicts_with = "chart")]
        dump_stages: Option<PathBuf>,
        /// Parameters as JSON, or the path of a JSON file.
        #[arg(long)]
        params: Option<String>,
        #[arg(long)]
        out: PathBuf,
    },
    /// Measure the difference of two .npy files from `--dump-stages`. Exits
    /// with 1 when it is over the limit.
    CompareStage {
        a: PathBuf,
        b: PathBuf,
        #[arg(long, default_value_t = 0.002)]
        max: f32,
    },
    /// Write the expected image of the test chart, without using the GPU.
    ChartReference {
        #[arg(long)]
        out: PathBuf,
    },
    /// Write the synthetic photos used by the tests.
    MakeSamples { folder: PathBuf },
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

/// Longest side of the picture that the page edits, and that a picture with all
/// pixels takes its measurements from. Same as in web/src/editor.ts.
const PREVIEW_LONG_EDGE: u32 = 2560;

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
        Command::Inspect { file } => {
            let mut info = match open(&file)?.info {
                PhotoInfo::Raw(info) => serde_json::to_value(&info),
                PhotoInfo::Image(info) => serde_json::to_value(&info),
            }
            .expect("info is plain data");
            // A curve can be a table too.
            if let Some(curves) = info
                .pointer_mut("/color/curves")
                .and_then(|v| v.as_array_mut())
            {
                for values in curves
                    .iter_mut()
                    .filter_map(|curve| curve.get_mut("values"))
                {
                    *values = json!("...");
                }
            }
            // The large tables are not for reading.
            for table in [
                "/look/localGain/gains",
                "/look/table/entries",
                "/look/toneCurve",
            ] {
                if let Some(table) = info.pointer_mut(table)
                    && !table.is_null()
                {
                    *table = json!("...");
                }
            }
            let json = serde_json::to_string_pretty(&info).expect("info is plain data");
            println!("{json}");
        }
        Command::Survey { file } => pollster::block_on(survey(&file))?,
        Command::MakeSamples { folder } => {
            for (name, bytes) in anthotype_samples::files() {
                write_file(&folder.join(name), &bytes)?;
            }
        }
        Command::Render {
            file,
            long_edge,
            dump_stages,
            params,
            out,
            ..
        } => {
            let params = read_params(params)?;
            pollster::block_on(render(file, long_edge, dump_stages, params, &out))?;
        }
        Command::CompareStage { a, b, max } => {
            let result = npy::compare(&npy::read(&a)?, &npy::read(&b)?)?;
            let pass = result.max_difference <= max;
            println!(
                "{}",
                json!({ "pass": pass, "result": result, "limit": max })
            );
            return Ok(exit_code(pass));
        }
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

async fn render(
    file: Option<PathBuf>,
    long_edge: Option<u32>,
    dump_stages: Option<PathBuf>,
    params: Params,
    out: &Path,
) -> CliResult<()> {
    let mut engine = Engine::headless().await?;
    let mut dumped = Vec::new();
    let image = if let Some(file) = file {
        let PhotoFrame { info, samples, .. } = open(&file)?;
        engine.set_params(params)?;
        if let Some(folder) = dump_stages {
            for image in engine.dump_stages(info, &samples, long_edge).await? {
                dumped.push(write_stage(&folder, &image)?);
            }
            engine.read_pixels().await?
        } else if long_edge.is_some() {
            engine.load(info, &samples, long_edge).await?;
            engine.read_pixels().await?
        } else {
            engine.load(info, &samples, Some(PREVIEW_LONG_EDGE)).await?;
            engine
                .read_whole_full_size(&samples, FullSize::default())
                .await?
        }
    } else {
        engine.load_chart()?;
        engine.set_params(params)?;
        engine.read_pixels().await?
    };
    write_png(out, (image.width, image.height), &image.pixels)?;
    let report = json!({
        "out": out,
        "width": image.width,
        "height": image.height,
        "gpu": engine.info(),
        "stages": dumped,
    });
    println!("{report}");
    Ok(())
}

async fn survey(path: &Path) -> CliResult<()> {
    let RawFrame { info, samples, .. } = anthotype_raw::decode(read_file(path)?)?;
    let mut report = json!({
        "make": info.make,
        "model": info.model,
        "width": info.width,
        "height": info.height,
        "whiteBalance": info.as_shot,
        "warnings": info.warnings,
    });
    let mut engine = Engine::headless().await?;
    // Averaging needs no more detail.
    engine.load(info, &samples, Some(512)).await?;
    let image = engine.read_pixels().await?;
    let picture = anthotype_raw::embedded_picture(read_file(path)?);
    // [green to red, blue to yellow], or null without a picture.
    report["colorCast"] = json!(picture.and_then(|picture| {
        let rendered = image
            .pixels
            .as_chunks()
            .0
            .iter()
            .map(|[r, g, b, _]| [*r, *g, *b]);
        color_cast(rendered, picture.pixels.as_chunks().0.iter().copied())
    }));
    println!("{report}");
    Ok(())
}

/// Returns the path of the .npy file.
fn write_stage(folder: &Path, image: &StageImage) -> CliResult<PathBuf> {
    let path = folder.join(format!("{}.npy", image.stage.file_stem()));
    write_file(&path, &npy::encode(image))?;
    let is_linear = !matches!(image.stage, Stage::Display | Stage::Curve);
    let to_byte = |v: f32| {
        // A plain gamma is enough to look at linear values.
        let v = v.clamp(0.0, 1.0);
        let v = if is_linear { v.powf(1.0 / 2.2) } else { v };
        (v * 255.0).round() as u8
    };
    let rgba8: Vec<u8> = image
        .values
        .chunks_exact(image.channels as usize)
        .flat_map(|texel| {
            let [r, g, b] = [0, 1, 2].map(|c| to_byte(texel[c.min(texel.len() - 1)]));
            [r, g, b, 255]
        })
        .collect();
    let size = (image.width, image.height);
    write_png(&path.with_extension("png"), size, &rgba8)?;
    Ok(path)
}

fn open(path: &Path) -> CliResult<PhotoFrame> {
    let file = read_file(path)?;
    Ok(if anthotype_photo::format_name(&file) == Some("HEIC") {
        anthotype_heic::decode(&file)?
    } else {
        anthotype_photo::open(file)?
    })
}

fn read_file(path: &Path) -> CliResult<Vec<u8>> {
    std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()).into())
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
    Ok(exit_code(pass))
}

fn exit_code(pass: bool) -> ExitCode {
    if pass {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

fn read_image(path: &Path) -> CliResult<image::RgbaImage> {
    let image = image::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(image.to_rgba8())
}

fn write_png(path: &Path, (width, height): (u32, u32), rgba8: &[u8]) -> CliResult<()> {
    let mut png = std::io::Cursor::new(Vec::new());
    image::write_buffer_with_format(
        &mut png,
        rgba8,
        width,
        height,
        image::ColorType::Rgba8,
        image::ImageFormat::Png,
    )
    .map_err(|e| format!("{}: {e}", path.display()))?;
    write_file(path, png.get_ref())
}

/// Writes a file and the folders it needs.
fn write_file(path: &Path, bytes: &[u8]) -> CliResult<()> {
    path.parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| std::fs::write(path, bytes))
        .map_err(|e| format!("{}: {e}", path.display()).into())
}
