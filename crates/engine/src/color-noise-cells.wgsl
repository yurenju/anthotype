// First step of removing color noise, see color_noise.rs: the mean of every
// cell of the photo. Alpha is the lens shading factor there.

struct Uniforms {
    luminance: vec4f,
    shot: vec4f,
    read: vec4f,
    // Sensor position of the first texel of the tile. A multiple of the cell.
    origin: vec2i,
    // Active area on the sensor: first position and size.
    active_origin: vec2i,
    active_size: vec2i,
    // As in mosaic.wgsl.
    gain_origin: vec2f,
    gain_density: vec2f,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var photo: texture_2d<f32>;
@group(0) @binding(2) var gains: texture_2d<f32>;

// Same as in color_noise.rs.
const CELL: i32 = 4;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

fn gain(sensor: vec2f) -> f32 {
    let last = vec2f(textureDimensions(gains)) - 1.0;
    let at = (sensor - vec2f(u.active_origin)) / vec2f(u.active_size);
    let grid = clamp((at - u.gain_origin) * u.gain_density, vec2f(0.0), last);
    let low = vec2i(grid);
    let high = min(low + 1, vec2i(last));
    let f = grid - vec2f(low);
    let top = mix(textureLoad(gains, low, 0), textureLoad(gains, vec2i(high.x, low.y), 0), f.x);
    let bottom = mix(textureLoad(gains, vec2i(low.x, high.y), 0), textureLoad(gains, high, 0), f.x);
    return dot(mix(top, bottom, f.y), vec4f(0.25));
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let first = vec2i(position.xy) * CELL;
    var sum = vec3f(0.0);
    for (var y = 0; y < CELL; y++) {
        for (var x = 0; x < CELL; x++) {
            sum += textureLoad(photo, first + vec2i(x, y), 0).rgb;
        }
    }
    let center = vec2f(u.origin + first) + 0.5 * f32(CELL);
    return vec4f(sum / f32(CELL * CELL), gain(center));
}
