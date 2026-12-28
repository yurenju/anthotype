// Balanced camera color to the screen: denoise, sharpen, color matrix, local gain, dehaze,
// exposure, highlights and shadows, texture and clarity, look table, tone curve,
// contrast, saturation, color mix, sRGB, curves. Runs on every slider change, so it reads
// only the prepared preview. The look follows chapter 6 of the DNG
// specification.

struct Uniforms {
    // Custom white balance relative to the one in the preview.
    rebalance: vec4f,
    // Rows of the balanced camera to linear Rec.2020 matrix.
    to_rec2020: array<vec4f, 3>,
    // Rows of the linear Rec.2020 to linear sRGB matrix.
    to_srgb: array<vec4f, 3>,
    // Between linear Rec.2020 and the light that the cones of the eye see, for
    // Oklab.
    to_cones: array<vec4f, 3>,
    from_cones: array<vec4f, 3>,
    // Between linear Rec.2020 and linear ProPhoto RGB, where the look works.
    to_prophoto: array<vec4f, 3>,
    from_prophoto: array<vec4f, 3>,
    // For each color: how far its hue turns, what to add to the factor for its
    // saturation, stops, and its hue. Hues go up and are in radians.
    color_mix: array<vec4f, 8>,
    // Hues, saturations, values, and 1 when value is sRGB encoded. 0: no table.
    table_size: vec4u,
    // Columns, rows and steps. 0: no map.
    local_gain_size: vec4u,
    // Shares of red, green, blue and the smallest channel in the brightness.
    local_gain_weights: vec4f,
    // Grid position of the photo's corner, and its size in grid steps.
    local_gain_origin: vec2f,
    local_gain_extent: vec2f,
    // Where the corner of the picture is in the preview, and the steps there for
    // one pixel to the right and one down. See `Picture` in crop.rs.
    origin: vec2f,
    step_x: vec2f,
    step_y: vec2f,
    // 0: denoise, sharpen and Rec.2020, 1: + local gain, 2: + dehaze, 3: + exposure,
    // 4: + highlights and shadows, 5: + texture and clarity, 6: + look table,
    // 7: + tone curve, 8: + contrast, whites and blacks,
    // 9: + vibrance and saturation, 10: + color mix,
    // 11: + sRGB display, 12: + curves.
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
    texture: f32,
    clarity: f32,
    dehaze: f32,
    // Brightness of the haze, before the exposure.
    haze_light: f32,
    // 1 when the picture is turned, so that its pixels are between others.
    is_between: u32,
    // From 0 to 1.
    denoise: f32,
    // The preview can be a part of the photo. This is where its corner is, and
    // the size of the whole photo, both in pixels of the preview.
    part_origin: vec2f,
    photo_size: vec2f,
    // Texels of the preview that belong to the part, and the first of them.
    part_size: vec2f,
    part_start: vec2i,
    // From 0 to 1.
    sharpen: f32,
    // 1 when places outside of the part stay as they are.
    is_layer: u32,
    // 0 when no color is changed.
    has_color_mix: u32,
    // How colorful a place has to be, as chroma of Oklab, for its color to be
    // changed at all, and for all of the change.
    gray: f32,
    colored: f32,
    // How many of the masks are there.
    mask_count: u32,
    // Without the one that the photo asks for.
    edit_stops: f32,
    // The mask that is painted over the picture, or -1.
    shown_mask: i32,
    // Exponents of 2 for red, green and blue at 100.
    warmer: vec4f,
    more_magenta: vec4f,
    masks: array<Mask, 16>,
    shapes: array<Shape, 32>,
}

// A part of where a mask applies.
struct Shape {
    // Turns a place in the photo, from 0 to 1, into how far it is along the
    // gradient: 0 where it starts to fade, and 1 where nothing is left. For an
    // ellipse, both rows give the place in it, whose edge is 1 from the center.
    across: vec3f,
    // Where an ellipse starts to fade, from the center. -1 for a gradient.
    start: f32,
    down: vec3f,
    // Of INVERTED and SUBTRACTED.
    flags: u32,
}
const INVERTED: u32 = 1u;
const SUBTRACTED: u32 = 2u;

// Edits of a part of the photo, on the same scales as those of the whole.
struct Mask {
    // Which of the shapes are its own: from the first one to before the end.
    first: u32,
    end: u32,
    // Exposure in stops, contrast, highlights, shadows.
    light: vec4f,
    // Whites, blacks, temperature, tint.
    color: vec4f,
    // Saturation, texture, clarity, dehaze.
    effects: vec4f,
}

// The edits at the place that is drawn. Without masks, those of `Uniforms`.
struct Edits {
    exposure_stops: f32,
    exposure_gain: f32,
    contrast: f32,
    highlights: f32,
    shadows: f32,
    whites: f32,
    blacks: f32,
    saturation: f32,
    texture: f32,
    clarity: f32,
    dehaze: f32,
    // Factors for red, green and blue.
    balance: vec3f,
}
var<private> e: Edits;
// How much of the mask that is painted over the picture there is here.
var<private> painted: f32 = 0.0;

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
// See details.rs.
@group(0) @binding(7) var details: texture_2d<f32>;
// See haze.rs.
@group(0) @binding(8) var haze: texture_2d<f32>;
// See fine.rs. As large as the preview.
@group(0) @binding(9) var fine: texture_2d<f32>;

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

// `at` is the position in the photo, from 0 to 1.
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

// A map that covers the photo, between its texels.
// `at` is the position in the photo, from 0 to 1.
fn map_at(map: texture_2d<f32>, at: vec2f) -> vec4f {
    let size = vec2f(textureDimensions(map));
    let grid = clamp(at * size - 0.5, vec2f(0.0), size - 1.0);
    let low = vec2u(grid);
    let high = min(low + 1u, vec2u(size) - 1u);
    let f = grid - vec2f(low);
    let top = mix(
        textureLoad(map, low, 0),
        textureLoad(map, vec2u(high.x, low.y), 0),
        f.x,
    );
    let bottom = mix(
        textureLoad(map, vec2u(low.x, high.y), 0),
        textureLoad(map, high, 0),
        f.x,
    );
    return mix(top, bottom, f.y);
}

// Brightness around a pixel in stops below white, before the exposure.
fn brightness_around(color: vec3f, at: vec2f) -> f32 {
    let line = map_at(surroundings, at).xy;
    return line.x * log2(max(dot(u.luminance.rgb, color), DARKEST)) + line.y;
}

// Same as in surroundings.rs.
const DARKEST: f32 = 0.000244140625;

// Share of the haze that is taken away at 100, and of the light that comes from
// new haze at -100.
const DEHAZE_MOST: f32 = 0.75;
const HAZE_MOST: f32 = 0.2;
// Without haze, colors are stronger. This is the share of that which comes back.
// All of it would turn clouds blue and pale walls yellow, because their faint
// tint is mostly the light of the haze.
const DEHAZE_COLOR: f32 = 0.5;

// Factor for all channels, and what to add to them. The haze is gray, so gray
// stays gray.
fn dehaze_line(color: vec3f, at: vec2f) -> vec2f {
    if e.dehaze < 0.0 {
        let veil = -e.dehaze * HAZE_MOST;
        return vec2f(1.0 - veil, veil * u.haze_light);
    }
    let line = map_at(haze, at).xy;
    let brightness = dot(u.luminance.rgb, color);
    // There cannot be more haze than light in any channel.
    let most = clamp(smallest(color) / u.haze_light, 0.0, 1.0);
    let root = line.x * sqrt(clamp(brightness / u.haze_light, 0.0, 1.0)) + line.y;
    let seen = min(root * max(root, 0.0), most);
    let veil = e.dehaze * DEHAZE_MOST * seen;
    if veil <= 0.0 {
        // Also where noise or a strong color makes the brightness negative.
        return vec2f(1.0, 0.0);
    }
    let clear = (brightness - veil * u.haze_light) / (1.0 - veil);
    // Between keeping how colorful it is and taking the haze from each channel.
    let factor = mix(clear / brightness, 1.0 / (1.0 - veil), DEHAZE_COLOR);
    return vec2f(factor, clear - factor * brightness);
}

// Moves whole areas by up to this many stops. The slopes are gentle enough that
// a brighter area always stays brighter, also with both edits at their ends.
const HIGHLIGHT_STOPS: f32 = 1.5;
const SHADOW_STOPS: f32 = 2.0;

// In stops, for a place with this brightness around it.
fn highlights_and_shadows(around: f32) -> f32 {
    let bright = smoothstep(-4.0, 0.5, around);
    let dark = 1.0 - smoothstep(-7.0, -2.0, around);
    return e.highlights * HIGHLIGHT_STOPS * bright + e.shadows * SHADOW_STOPS * dark;
}

// How many times the details of the photo are added at 100, and taken away at
// -100. Less than all of them, so that the photo still looks sharp. With more
// clarity than 2.2, brighter places could end up darker than their neighbors.
const TEXTURE_MORE: f32 = 1.5;
const TEXTURE_LESS: f32 = 0.8;
const CLARITY_MORE: f32 = 2.0;
const CLARITY_LESS: f32 = 1.0;
// Clarity is mostly used in small amounts, so the slider starts this much
// steeper and gets flatter towards its ends.
const CLARITY_START: f32 = 1.6;
// How much of the fine details follows the larger ones.
const CLARITY_FINE: f32 = 0.4;

// In stops, for a place with this brightness around it.
fn texture_and_clarity(around: f32, at: vec2f) -> f32 {
    let both = map_at(details, at);
    let detail = mix(both.xy, both.zw, u.denoise);
    // Details close to black are mostly noise.
    let visible = smoothstep(-10.0, -6.0, around);
    // Clarity is for the middle. It keeps out of black and white.
    let middle = smoothstep(-9.0, -4.0, around) * (1.0 - smoothstep(-1.0, 1.0, around));
    let fine = e.texture * select(TEXTURE_LESS, TEXTURE_MORE, e.texture > 0.0) * visible;
    let bent = e.clarity * mix(CLARITY_START, 1.0, abs(e.clarity)) * middle;
    let larger = bent * select(CLARITY_LESS, CLARITY_MORE, e.clarity > 0.0);
    // Both together must not take more away than there is.
    let all_fine = max(fine + CLARITY_FINE * larger, -TEXTURE_LESS);
    return dot(detail, vec2f(all_fine, larger));
}

// How far whites and blacks move the ends, and how much contrast bends the
// middle. All work on sRGB encoded values, where steps look even.
const WHITES_REACH: f32 = 0.15;
const BLACKS_REACH: f32 = 0.1;
const CONTRAST_BEND: f32 = 1.6;

fn contrast_at(linear: f32) -> f32 {
    var v = srgb_encode(vec3f(linear)).r;
    let d = 1.0 - v;
    v += e.blacks * BLACKS_REACH * d * d * d;
    v += e.whites * WHITES_REACH * v * v * v;
    v = clamp(v, 0.0, 1.0);
    v += e.contrast * CONTRAST_BEND * v * (1.0 - v) * (v - 0.5);
    return srgb_decode(v);
}

// Keeps the brightness. Vibrance leaves colors alone that are strong already.
fn saturate_colors(color: vec3f) -> vec3f {
    let high = largest(color);
    let strength = clamp((high - smallest(color)) / max(high, 1e-6), 0.0, 1.0);
    let factor = (1.0 + e.saturation) * (1.0 + u.vibrance * (1.0 - strength));
    return mix(vec3f(dot(u.luminance.rgb, color)), color, factor);
}

const TURN: f32 = 6.283185307;

// Oklab (Bjorn Ottosson, 2020) keeps the brightness when the hue changes.
fn mix_colors(color: vec3f) -> vec3f {
    let cones = transform(u.to_cones, color);
    let root = sign(cones) * pow(abs(cones), vec3f(1.0 / 3.0));
    let lightness = dot(root, vec3f(0.2104542553, 0.7936177850, -0.0040720468));
    let a = dot(root, vec3f(1.9779984951, -2.4285922050, 0.4505937099));
    let b = dot(root, vec3f(0.0259040371, 0.7827717662, -0.8086757660));
    let chroma = length(vec2f(a, b));
    let strength = smoothstep(u.gray, u.colored, chroma);
    if strength <= 0.0 {
        return color;
    }
    let change = color_change(atan2(b, a)) * strength;
    if all(change == vec3f(0.0)) {
        return color;
    }
    let turn = vec2f(cos(change.x), sin(change.x));
    let ab = vec2f(a * turn.x - b * turn.y, a * turn.y + b * turn.x) * (1.0 + change.y);
    let new_root = lightness + vec3f(
        dot(ab, vec2f(0.3963377774, 0.2158037573)),
        dot(ab, vec2f(-0.1055613458, -0.0638541728)),
        dot(ab, vec2f(-0.0894841775, -1.2914855480)),
    );
    let mixed = transform(u.from_cones, new_root * new_root * new_root) * exp2(change.z);
    return keep_on_screen(mixed, color);
}

// The edit for a hue, between those of the two closest colors.
fn color_change(hue: f32) -> vec3f {
    let first = u.color_mix[0].w;
    let at = first + fract((hue - first) / TURN) * TURN;
    // Magenta, until a color further on is found. Red comes after it again.
    var low = u.color_mix[7];
    var high = u.color_mix[0];
    high.w += TURN;
    for (var i = 0u; i < 7u; i++) {
        if at < u.color_mix[i + 1u].w {
            low = u.color_mix[i];
            high = u.color_mix[i + 1u];
            break;
        }
    }
    return mix(low.xyz, high.xyz, smoothstep(low.w, high.w, at));
}

// Another hue or more light can need more of a channel than the screen has.
// Cutting it off would change hue and brightness, so this makes the color
// paler. What the photo itself had outside of the screen stays possible, so
// that a small edit is a small change.
fn keep_on_screen(color: vec3f, before: vec3f) -> vec3f {
    let original = transform(u.to_srgb, before);
    let after = transform(u.to_srgb, color);
    let low = min(smallest(original), 0.0);
    let high = max(largest(original), 1.0);
    let gray = clamp(dot(u.luminance.rgb, color), low, high);
    var share = 1.0;
    if smallest(after) < low {
        share = (gray - low) / (gray - smallest(after));
    }
    if largest(after) > high {
        share = min(share, (high - gray) / (largest(after) - gray));
    }
    return mix(vec3f(gray), color, share);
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

// Shares of four pixels in a row, for a place this far from the second to the
// third (Catmull-Rom). Sharper than a mean of the nearest two.
fn shares(f: f32) -> vec4f {
    return vec4f(
        f * (f * (1.0 - 0.5 * f) - 0.5),
        f * f * (1.5 * f - 2.5) + 1.0,
        f * (f * (2.0 - 1.5 * f) + 0.5),
        f * f * (0.5 * f - 0.5),
    );
}

// Blown areas are already neutral and have no color to correct.
fn rebalance(camera: vec4f) -> vec3f {
    return camera.rgb * mix(u.rebalance.rgb, vec3f(1.0), camera.a);
}

// A pixel of the preview, counted from the start of the part, with less noise
// and sharper.
fn preview_at(at: vec2i) -> vec3f {
    let texel = at + u.part_start;
    var camera = textureLoad(preview, texel, 0);
    if u.denoise > 0.0 || u.sharpen > 0.0 {
        // The same for all channels, which changes the brightness by as much and
        // leaves the color.
        let change = dot(vec2f(-u.denoise, u.sharpen), textureLoad(fine, texel, 0).rg);
        camera += vec4f(vec3f(change), 0.0);
    }
    return rebalance(camera);
}

// The balanced preview at any position, which counts pixels from the corner.
fn preview_between(position: vec2f) -> vec3f {
    let last = vec2i(u.part_size) - 1;
    let first = floor(position - 0.5);
    let f = position - 0.5 - first;
    var across = shares(f.x);
    var down = shares(f.y);
    var sum = vec3f(0.0);
    var low = vec3f(65504.0);
    var high = vec3f(-65504.0);
    for (var y = 0; y < 4; y++) {
        for (var x = 0; x < 4; x++) {
            let texel = vec2i(first) + vec2i(x, y) - 1;
            let color = preview_at(clamp(texel, vec2i(0), last));
            sum += color * across[x] * down[y];
            low = min(low, color);
            high = max(high, color);
        }
    }
    // Some shares are negative, which would draw lines along strong edges.
    return clamp(sum, low, high);
}

// How much of a shape there is at a place in the photo.
fn share_of(shape: Shape, place: vec3f) -> f32 {
    let across = dot(shape.across, place);
    var gone: f32;
    if shape.start < 0.0 {
        gone = smoothstep(0.0, 1.0, across);
    } else {
        gone = smoothstep(shape.start, 1.0, length(vec2f(across, dot(shape.down, place))));
    }
    return select(1.0 - gone, gone, (shape.flags & INVERTED) != 0u);
}

// How much of all shapes of a mask there is. Where two overlap, it is not twice
// as much.
fn share_of_all(mask: Mask, place: vec3f) -> f32 {
    var share = 0.0;
    for (var i = mask.first; i < mask.end; i++) {
        let shape = u.shapes[i];
        let other = 1.0 - share_of(shape, place);
        if (shape.flags & SUBTRACTED) != 0u {
            share *= other;
        } else {
            share = 1.0 - (1.0 - share) * other;
        }
    }
    return share;
}

fn collect_edits(at: vec2f) {
    e = Edits(
        u.exposure_stops, u.exposure_gain, u.contrast, u.highlights, u.shadows, u.whites,
        u.blacks, u.saturation, u.texture, u.clarity, u.dehaze, vec3f(1.0),
    );
    if u.mask_count == 0u {
        return;
    }
    var light = vec4f(u.edit_stops, u.contrast, u.highlights, u.shadows);
    var color = vec4f(u.whites, u.blacks, 0.0, 0.0);
    var effects = vec4f(u.saturation, u.texture, u.clarity, u.dehaze);
    let place = vec3f(at, 1.0);
    for (var i = 0u; i < u.mask_count; i++) {
        let share = share_of_all(u.masks[i], place);
        if i32(i) == u.shown_mask {
            painted = share;
        }
        light += share * u.masks[i].light;
        color += share * u.masks[i].color;
        effects += share * u.masks[i].effects;
    }
    light = clamp(light, vec4f(-5.0, -1.0, -1.0, -1.0), vec4f(5.0, 1.0, 1.0, 1.0));
    color = clamp(color, vec4f(-1.0), vec4f(1.0));
    effects = clamp(effects, vec4f(-1.0), vec4f(1.0));
    let stops = light.x - u.edit_stops;
    e.exposure_stops += stops;
    e.exposure_gain *= exp2(stops);
    e.contrast = light.y;
    e.highlights = light.z;
    e.shadows = light.w;
    e.whites = color.x;
    e.blacks = color.y;
    if color.z != 0.0 || color.w != 0.0 {
        let balance = exp2(color.z * u.warmer.rgb + color.w * u.more_magenta.rgb);
        // Gray keeps its brightness.
        e.balance = balance / dot(u.luminance.rgb, balance);
    }
    e.saturation = effects.x;
    e.texture = effects.y;
    e.clarity = effects.z;
    e.dehaze = effects.w;
}

// What a mask is painted with, and how much of it at most, to still see the photo.
const PAINT: vec3f = vec3f(0.93, 0.16, 0.16);
const PAINT_MOST: f32 = 0.55;

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p = u.area_origin + position.xy * u.area_scale;
    if u.is_between == 0u {
        // The middle of a pixel, also when the target leaves some out.
        p = floor(p) + 0.5;
    }
    let source = u.origin + p.x * u.step_x + p.y * u.step_y;
    if u.is_layer == 1u && (any(source < vec2f(0.0)) || any(source >= u.part_size)) {
        discard;
    }
    var balanced: vec3f;
    if u.is_between == 0u {
        balanced = preview_at(vec2i(source));
    } else {
        balanced = preview_between(source);
    }
    var color = transform(u.to_rec2020, balanced);
    let at = (source + u.part_origin) / u.photo_size;
    collect_edits(at);
    if u.last_stage >= 1u && u.local_gain_size.z > 0u {
        color *= local_gain(color, at);
    }
    // Every edit that is at 0 is left out, so that it changes no bit.
    var dehazed = vec2f(1.0, 0.0);
    if u.last_stage >= 2u && e.dehaze != 0.0 {
        dehazed = dehaze_line(color, at);
    }
    let has_light = u.last_stage >= 4u && (e.highlights != 0.0 || e.shadows != 0.0);
    let has_details = u.last_stage >= 5u && (e.texture != 0.0 || e.clarity != 0.0);
    if has_light || has_details {
        // Before the exposure, because the surroundings are measured there.
        var around = brightness_around(color, at);
        if e.dehaze != 0.0 {
            around = log2(max(exp2(around) * dehazed.x + dehazed.y, DARKEST));
        }
        around += e.exposure_stops;
        var stops = 0.0;
        if has_light {
            stops = highlights_and_shadows(around);
        }
        if has_details {
            stops += texture_and_clarity(around + stops, at);
        }
        dehazed *= exp2(stops);
    }
    if u.last_stage >= 2u {
        color = color * dehazed.x + dehazed.y;
    }
    if u.last_stage >= 3u {
        color *= e.exposure_gain;
        if u.mask_count > 0u {
            color *= e.balance;
        }
    }
    let has_table = u.last_stage >= 6u && u.table_size.x > 0u;
    let has_tone = u.last_stage >= 7u && u.tone_samples > 0u;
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
    if u.last_stage >= 8u && (e.contrast != 0.0 || e.whites != 0.0 || e.blacks != 0.0) {
        color = clamp(transform(u.to_prophoto, color), vec3f(0.0), vec3f(1.0));
        color = transform(u.from_prophoto, apply_contrast(color));
    }
    if u.last_stage >= 9u && (u.vibrance != 0.0 || e.saturation != 0.0) {
        color = saturate_colors(color);
    }
    if u.last_stage >= 10u && u.has_color_mix == 1u {
        color = mix_colors(color);
    }
    if u.last_stage >= 11u {
        color = srgb_encode(transform(u.to_srgb, color));
    }
    if u.last_stage >= 12u && u.curve_samples > 0u {
        color = apply_curves(color);
    }
    if u.shown_mask >= 0 {
        color = mix(color, PAINT, painted * PAINT_MOST);
    }
    return vec4f(color, 1.0);
}
