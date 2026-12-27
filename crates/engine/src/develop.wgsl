// Balanced camera color to the screen: color matrix, local gain, exposure,
// highlights and shadows, look table, tone curve, contrast, saturation, sRGB,
// curves. Runs on every slider change, so it reads only the prepared preview.
// The look follows chapter 6 of the DNG specification.

struct Uniforms {
    // Custom white balance relative to the one in the preview.
    rebalance: vec4f,
    // Rows of the balanced camera to linear Rec.2020 matrix.
    to_rec2020: array<vec4f, 3>,
    // Rows of the linear Rec.2020 to linear sRGB matrix.
    to_srgb: array<vec4f, 3>,
    // Between linear Rec.2020 and linear ProPhoto RGB, where the look works.
    to_prophoto: array<vec4f, 3>,
    from_prophoto: array<vec4f, 3>,
    // Hues, saturations, values, and 1 when value is sRGB encoded. 0: no table.
    table_size: vec4u,
    // Columns, rows and steps. 0: no map.
    local_gain_size: vec4u,
    // Shares of red, green, blue and the smallest channel in the brightness.
    local_gain_weights: vec4f,
    // Grid position of the preview's corner, and its size in grid steps.
    local_gain_origin: vec2f,
    local_gain_extent: vec2f,
    // Output pixel to preview pixel, for photo orientation.
    origin: vec2i,
    step_x: vec2i,
    step_y: vec2i,
    // 0: Rec.2020, 1: + local gain, 2: + exposure, 3: + highlights and shadows,
    // 4: + look table, 5: + tone curve, 6: + contrast, whites and blacks,
    // 7: + vibrance and saturation, 8: + sRGB display, 9: + curves.
    last_stage: u32,
    // Exposure factor of an unedited photo, and with the edit.
    baseline_gain: f32,
    exposure_gain: f32,
    // Share of the largest channel.
    local_gain_weight_max: f32,
    // 0: no tone curve.
    tone_samples: u32,
    // 0 when all curves are straight.
    curve_samples: u32,
    // Target pixel to output pixel. (0, 0) and (1, 1) for the whole picture.
    area_origin: vec2f,
    area_scale: vec2f,
    // Shares of linear red, green and blue in the brightness.
    luminance: vec4f,
    // Edits, from -1 to 1.
    highlights: f32,
    shadows: f32,
    contrast: f32,
    whites: f32,
    blacks: f32,
    vibrance: f32,
    saturation: f32,
    // Of the photo and the edit.
    exposure_stops: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var preview: texture_2d<f32>;
// Lists, row by row.
@group(0) @binding(2) var local_gains: texture_2d<f32>;
@group(0) @binding(3) var table: texture_2d<f32>;
@group(0) @binding(4) var tone: texture_2d<f32>;
// See surroundings.rs.
@group(0) @binding(5) var surroundings: texture_2d<f32>;
// Red, green and blue after the curves, for display values from 0 to 1.
@group(0) @binding(6) var curves: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

fn transform(rows: array<vec4f, 3>, v: vec3f) -> vec3f {
    return vec3f(dot(rows[0].xyz, v), dot(rows[1].xyz, v), dot(rows[2].xyz, v));
}

fn srgb_encode(linear: vec3f) -> vec3f {
    let v = clamp(linear, vec3f(0.0), vec3f(1.0));
    return select(1.055 * pow(v, vec3f(1.0 / 2.4)) - 0.055, v * 12.92, v <= vec3f(0.0031308));
}

fn srgb_decode(v: f32) -> f32 {
    return select(pow((v + 0.055) / 1.055, 2.4), v / 12.92, v <= 0.04045);
}

fn smallest(v: vec3f) -> f32 {
    return min(v.r, min(v.g, v.b));
}

fn largest(v: vec3f) -> f32 {
    return max(v.r, max(v.g, v.b));
}

// Texel of a list. The width is LIST_WIDTH in develop.rs.
fn place(i: u32) -> vec2u {
    return vec2u(i % 1024u, i / 1024u);
}

// The factor for a brightness at one point of the local gain map.
fn point_gain(column: u32, row: u32, step: f32) -> f32 {
    let size = u.local_gain_size;
    let first = (row * size.x + column) * size.z;
    let low = min(u32(step), size.z - 1u);
    let high = min(low + 1u, size.z - 1u);
    let a = textureLoad(local_gains, place(first + low), 0).r;
    let b = textureLoad(local_gains, place(first + high), 0).r;
    return mix(a, b, step - f32(low));
}

// `at` is the position in the preview, from 0 to 1.
fn local_gain(color: vec3f, at: vec2f) -> f32 {
    let size = u.local_gain_size;
    let c = max(transform(u.to_prophoto, color), vec3f(0.0));
    let brightness = dot(u.local_gain_weights, vec4f(c, smallest(c)))
        + u.local_gain_weight_max * largest(c);
    // The map is made for the photo with its normal exposure.
    let step = clamp(brightness * u.baseline_gain, 0.0, 1.0) * f32(size.z);
    let last = vec2f(size.xy - 1u);
    let grid = clamp(u.local_gain_origin + at * u.local_gain_extent, vec2f(0.0), last);
    let low = vec2u(grid);
    let high = min(low + 1u, size.xy - 1u);
    let f = grid - vec2f(low);
    let top = mix(point_gain(low.x, low.y, step), point_gain(high.x, low.y, step), f.x);
    let bottom = mix(point_gain(low.x, high.y, step), point_gain(high.x, high.y, step), f.x);
    return mix(top, bottom, f.y);
}

// Hue from 0 to 6, saturation and value.
fn to_hsv(c: vec3f) -> vec3f {
    let value = largest(c);
    let range = value - smallest(c);
    if range <= 0.0 {
        return vec3f(0.0, 0.0, value);
    }
    var hue: f32;
    if value == c.r {
        hue = (c.g - c.b) / range;
    } else if value == c.g {
        hue = 2.0 + (c.b - c.r) / range;
    } else {
        hue = 4.0 + (c.r - c.g) / range;
    }
    return vec3f(select(hue, hue + 6.0, hue < 0.0), range / value, value);
}

fn from_hsv(hsv: vec3f) -> vec3f {
    let k = (vec3f(5.0, 3.0, 1.0) + hsv.x) % 6.0;
    let share = clamp(min(k, 4.0 - k), vec3f(0.0), vec3f(1.0));
    return hsv.z * (1.0 - hsv.y * share);
}

fn table_entry(hue: u32, saturation: u32, value: u32) -> vec3f {
    let size = u.table_size;
    return textureLoad(table, place((value * size.x + hue) * size.y + saturation), 0).rgb;
}

fn table_row(hue: u32, value: u32, saturation: f32) -> vec3f {
    let low = min(u32(saturation), u.table_size.y - 2u);
    return mix(table_entry(hue, low, value), table_entry(hue, low + 1u, value), saturation - f32(low));
}

fn apply_table(color: vec3f) -> vec3f {
    let size = u.table_size;
    let hsv = to_hsv(color);
    var value = hsv.z;
    if size.w == 1u {
        value = srgb_encode(vec3f(value)).r;
    }
    let hue_at = hsv.x * f32(size.x) / 6.0;
    // Hue goes around, the others end.
    let hue_low = min(u32(hue_at), size.x - 1u);
    let hue_high = (hue_low + 1u) % size.x;
    let saturation_at = hsv.y * f32(size.y - 1u);
    let value_at = value * f32(size.z - 1u);
    let value_low = min(u32(value_at), size.z - 1u);
    let value_high = min(value_low + 1u, size.z - 1u);
    let hue_share = hue_at - f32(hue_low);
    let dark = mix(
        table_row(hue_low, value_low, saturation_at),
        table_row(hue_high, value_low, saturation_at),
        hue_share,
    );
    let bright = mix(
        table_row(hue_low, value_high, saturation_at),
        table_row(hue_high, value_high, saturation_at),
        hue_share,
    );
    let change = mix(dark, bright, value_at - f32(value_low));
    value = clamp(value * change.z, 0.0, 1.0);
    if size.w == 1u {
        value = srgb_decode(value);
    }
    // + 12 keeps the remainder positive for shifts down to -360 degrees.
    let hue = (hsv.x + change.x / 60.0 + 12.0) % 6.0;
    return from_hsv(vec3f(hue, clamp(hsv.y * change.y, 0.0, 1.0), value));
}

// Brightness around a pixel in stops below white, before the exposure. `at` is
// the position in the preview, from 0 to 1.
fn brightness_around(color: vec3f, at: vec2f) -> f32 {
    let own = log2(max(dot(u.luminance.rgb, color), DARKEST));
    let size = vec2f(textureDimensions(surroundings));
    let grid = clamp(at * size - 0.5, vec2f(0.0), size - 1.0);
    let low = vec2u(grid);
    let high = min(low + 1u, vec2u(size) - 1u);
    let f = grid - vec2f(low);
    let top = mix(
        textureLoad(surroundings, low, 0).rg,
        textureLoad(surroundings, vec2u(high.x, low.y), 0).rg,
        f.x,
    );
    let bottom = mix(
        textureLoad(surroundings, vec2u(low.x, high.y), 0).rg,
        textureLoad(surroundings, high, 0).rg,
        f.x,
    );
    let line = mix(top, bottom, f.y);
    return line.x * own + line.y;
}

// Same as in surroundings.rs.
const DARKEST: f32 = 0.000244140625;

// Moves whole areas by up to this many stops. The slopes are gentle enough that
// a brighter area always stays brighter, also with both edits at their ends.
const HIGHLIGHT_STOPS: f32 = 1.5;
const SHADOW_STOPS: f32 = 2.0;

fn highlights_and_shadows(color: vec3f, at: vec2f) -> vec3f {
    let around = brightness_around(color, at) + u.exposure_stops;
    let bright = smoothstep(-4.0, 0.5, around);
    let dark = 1.0 - smoothstep(-7.0, -2.0, around);
    let stops = u.highlights * HIGHLIGHT_STOPS * bright + u.shadows * SHADOW_STOPS * dark;
    return color * exp2(stops);
}

// How far whites and blacks move the ends, and how much contrast bends the
// middle. All work on sRGB encoded values, where steps look even.
const WHITES_REACH: f32 = 0.15;
const BLACKS_REACH: f32 = 0.1;
const CONTRAST_BEND: f32 = 1.6;

fn contrast_at(linear: f32) -> f32 {
    var v = srgb_encode(vec3f(linear)).r;
    let d = 1.0 - v;
    v += u.blacks * BLACKS_REACH * d * d * d;
    v += u.whites * WHITES_REACH * v * v * v;
    v = clamp(v, 0.0, 1.0);
    v += u.contrast * CONTRAST_BEND * v * (1.0 - v) * (v - 0.5);
    return srgb_decode(v);
}

// Keeps the brightness. Vibrance leaves colors alone that are strong already.
fn saturate_colors(color: vec3f) -> vec3f {
    let high = largest(color);
    let strength = clamp((high - smallest(color)) / max(high, 1e-6), 0.0, 1.0);
    let factor = (1.0 + u.saturation) * (1.0 + u.vibrance * (1.0 - strength));
    return mix(vec3f(dot(u.luminance.rgb, color)), color, factor);
}

fn tone_at(v: f32) -> f32 {
    let at = v * f32(u.tone_samples - 1u);
    let low = min(u32(at), u.tone_samples - 2u);
    let a = textureLoad(tone, place(low), 0).r;
    let b = textureLoad(tone, place(low + 1u), 0).r;
    return mix(a, b, at - f32(low));
}

// A curve applies to the largest and the smallest channel. The third keeps its
// relative place between them, which keeps the hue.
fn between(color: vec3f, new_low: f32, new_high: f32) -> vec3f {
    let low = smallest(color);
    let high = largest(color);
    if high <= low {
        return vec3f(new_low);
    }
    return new_low + (new_high - new_low) * (color - low) / (high - low);
}

fn apply_tone(color: vec3f) -> vec3f {
    return between(color, tone_at(smallest(color)), tone_at(largest(color)));
}

fn apply_contrast(color: vec3f) -> vec3f {
    return between(color, contrast_at(smallest(color)), contrast_at(largest(color)));
}

fn apply_curves(color: vec3f) -> vec3f {
    let last = u.curve_samples - 1u;
    let at = clamp(color, vec3f(0.0), vec3f(1.0)) * f32(last);
    let low = vec3u(at);
    let high = min(low + 1u, vec3u(last));
    let lower = vec3f(curve(low.r).r, curve(low.g).g, curve(low.b).b);
    let upper = vec3f(curve(high.r).r, curve(high.g).g, curve(high.b).b);
    return mix(lower, upper, at - vec3f(low));
}

fn curve(index: u32) -> vec3f {
    return textureLoad(curves, vec2u(index, 0u), 0).rgb;
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let p = vec2i(u.area_origin + position.xy * u.area_scale);
    let source = u.origin + p.x * u.step_x + p.y * u.step_y;
    let camera = textureLoad(preview, source, 0);
    // Blown areas are already neutral and have no color to correct.
    let balanced = camera.rgb * mix(u.rebalance.rgb, vec3f(1.0), camera.a);
    var color = transform(u.to_rec2020, balanced);
    let at = (vec2f(source) + 0.5) / vec2f(textureDimensions(preview));
    if u.last_stage >= 1u && u.local_gain_size.z > 0u {
        color *= local_gain(color, at);
    }
    // Every edit that is at 0 is left out, so that it changes no bit.
    if u.last_stage >= 3u && (u.highlights != 0.0 || u.shadows != 0.0) {
        // Before the exposure, because the surroundings are measured there.
        color = highlights_and_shadows(color, at);
    }
    if u.last_stage >= 2u {
        color *= u.exposure_gain;
    }
    let has_table = u.last_stage >= 4u && u.table_size.x > 0u;
    let has_tone = u.last_stage >= 5u && u.tone_samples > 0u;
    if has_table || has_tone {
        color = clamp(transform(u.to_prophoto, color), vec3f(0.0), vec3f(1.0));
        if has_table {
            color = apply_table(color);
        }
        if has_tone {
            color = apply_tone(color);
        }
        color = transform(u.from_prophoto, color);
    }
    if u.last_stage >= 6u && (u.contrast != 0.0 || u.whites != 0.0 || u.blacks != 0.0) {
        color = clamp(transform(u.to_prophoto, color), vec3f(0.0), vec3f(1.0));
        color = transform(u.from_prophoto, apply_contrast(color));
    }
    if u.last_stage >= 7u && (u.vibrance != 0.0 || u.saturation != 0.0) {
        color = saturate_colors(color);
    }
    if u.last_stage >= 8u {
        color = srgb_encode(transform(u.to_srgb, color));
    }
    if u.last_stage >= 9u && u.curve_samples > 0u {
        color = apply_curves(color);
    }
    return vec4f(color, 1.0);
}
