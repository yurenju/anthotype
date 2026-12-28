// Second step of removing color noise, see color_noise.rs: the color of every
// cell, averaged with the cells around it that have the same one. Runs twice.
// The second time, it reads its own result and looks further away.

struct Uniforms {
    // Shares of the balanced camera colors in the brightness.
    luminance: vec4f,
    // Variance of a balanced sample: shot * sample + read.
    shot: vec4f,
    read: vec4f,
    origin: vec2i,
    active_origin: vec2i,
    active_size: vec2i,
    gain_origin: vec2f,
    gain_density: vec2f,
    // Cells from one that is read to the next, and how many of them in each
    // direction.
    stride: i32,
    count: i32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var cells: texture_2d<f32>;

// Share of the noise of a sample that is left in the mean of a cell.
const CELL_NOISE: vec3f = vec3f(0.25, 0.125, 0.25);
// Two cells of the same color differ by 2 on average. From here on, they count
// as different colors.
const DIFFERENT: f32 = 14.0;
// Multiples of the noise in the brightness that a color ignores. Without this,
// the brightness of dark cells would be mostly noise and spoil their color.
const STEADY: f32 = 3.0;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let center = vec2i(position.xy);
    let last = vec2i(textureDimensions(cells)) - 1;
    let own = textureLoad(cells, center, 0);
    let brightness = dot(u.luminance.rgb, own.rgb);
    let color = own.rgb - brightness;
    let gain = own.a;
    let variance = (u.shot.rgb * max(own.rgb, vec3f(0.0)) * gain + u.read.rgb * gain * gain)
        * CELL_NOISE + 1e-10;
    let steady = STEADY * sqrt(dot(variance, vec3f(1.0)));
    let own_level = max(brightness, 0.0) + steady;
    let reach = f32((u.count + 1) * (u.count + 1));
    var sum = vec3f(0.0);
    var total = 0.0;
    for (var y = -u.count; y <= u.count; y++) {
        for (var x = -u.count; x <= u.count; x++) {
            let at = center + vec2i(x, y) * u.stride;
            if any(at < vec2i(0)) || any(at > last) {
                continue;
            }
            let other = textureLoad(cells, at, 0).rgb;
            let other_brightness = dot(u.luminance.rgb, other);
            // The same color in more light is stronger by as much.
            let factor = own_level / (max(other_brightness, 0.0) + steady);
            let in_own_light = (other - other_brightness) * factor;
            let away = in_own_light - color;
            let difference = dot(away * away / variance, vec3f(1.0 / 3.0)) / max(factor, 1.0);
            let same = max(1.0 - difference / DIFFERENT, 0.0);
            let near = max(1.0 - f32(x * x + y * y) / reach, 0.0);
            let weight = same * same * near;
            sum += weight * in_own_light;
            total += weight;
        }
    }
    return vec4f(brightness + sum / total, gain);
}
