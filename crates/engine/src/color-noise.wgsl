// Last step of removing color noise, see color_noise.rs: every pixel keeps its
// brightness and takes the color of the cells around it. Where none of them has
// its color, such as in a small light, it keeps its own.

struct Uniforms {
    // Shares of the balanced camera colors in the brightness.
    luminance: vec4f,
    // Variance of a balanced sample: shot * sample + read.
    shot: vec4f,
    read: vec4f,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var photo: texture_2d<f32>;
// After smoothing. Alpha is the lens shading factor.
@group(0) @binding(2) var cells: texture_2d<f32>;

// Same as in color_noise.rs.
const CELL: i32 = 4;
// Share of the noise of a sample that is left in the mean of 3 x 3 pixels.
const LOCAL_NOISE: vec3f = vec3f(0.4, 0.2, 0.4);
// Differences to the smoothed color, in multiples of the noise. The own color
// comes in between them.
const SAME: f32 = 4.0;
const DIFFERENT: f32 = 12.0;
// Differences in brightness count half when their square is this many times the
// variance of the noise.
const STEADY: f32 = 9.0;

// Multiples of the noise that a pixel changes by at most.
const MOST: f32 = 5.0;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let center = vec2i(position.xy);
    let last = vec2i(textureDimensions(photo)) - 1;
    let own = textureLoad(photo, center, 0);
    let own_brightness = dot(u.luminance.rgb, own.rgb);
    var local = vec3f(0.0);
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let weight = f32((2 - abs(x)) * (2 - abs(y))) / 16.0;
            local += weight * textureLoad(photo, clamp(center + vec2i(x, y), vec2i(0), last), 0).rgb;
        }
    }
    let local_brightness = dot(u.luminance.rgb, local);
    let local_color = local - local_brightness;
    let last_cell = vec2i(textureDimensions(cells)) - 1;
    let middle = center / CELL;
    let gain = textureLoad(cells, middle, 0).a;
    let pixel_variance = u.shot.rgb * max(local, vec3f(0.0)) * gain + u.read.rgb * gain * gain;
    let variance = pixel_variance * LOCAL_NOISE + 1e-10;
    let brightness_variance = dot(pixel_variance, u.luminance.rgb * u.luminance.rgb) + 1e-10;
    let floor_brightness = sqrt(dot(variance, vec3f(1.0)));
    let local_level = max(local_brightness, 0.0) + floor_brightness;

    var sum = vec3f(0.0);
    var total = 0.0;
    var best = 1e9;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let at = middle + vec2i(x, y);
            if any(at < vec2i(0)) || any(at > last_cell) {
                continue;
            }
            let cell = textureLoad(cells, at, 0).rgb;
            let cell_brightness = dot(u.luminance.rgb, cell);
            let cell_color = cell - cell_brightness;
            let level = max(cell_brightness, 0.0) + floor_brightness;
            let away = cell_color * (local_level / level) - local_color;
            let difference = dot(away * away / variance, vec3f(1.0 / 3.0));
            best = min(best, difference);
            let cell_center = (vec2f(at) + 0.5) * f32(CELL);
            let steps = abs(position.xy - cell_center) / (1.5 * f32(CELL));
            let near = max(1.0 - steps, vec2f(0.0));
            let weight = near.x * near.y * exp(-1.5 * difference) + 1e-20;
            // A color is stronger in more light. But the noise of the own
            // brightness must not give the grain a color.
            let more = own_brightness - cell_brightness;
            let sure = more * more / (more * more + STEADY * brightness_variance);
            let light = max(level + more * sure, 0.0) / level;
            sum += weight * cell_color * light;
            total += weight;
        }
    }
    let own_color = own.rgb - own_brightness;
    let keep = max(smoothstep(SAME, DIFFERENT, best), own.a);
    let change = (sum / total - own_color) * (1.0 - keep);
    // Noise explains only so much. A photo without any stays as it is.
    let size = sqrt(dot(change * change / (pixel_variance + 1e-10), vec3f(1.0 / 3.0)));
    let color = own_color + change * min(MOST / max(size, 1e-3), 1.0);
    return vec4f(own_brightness + color, own.a);
}
