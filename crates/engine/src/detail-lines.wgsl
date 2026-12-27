// First half of a guided filter, see surroundings.rs: the line that fits the
// neighborhood of each pixel, as slope and offset. Blue is the brightness of
// the pixel itself, in stops.

struct Uniforms {
    // Shares of linear red, green and blue in the brightness.
    luminance: vec4f,
    // Pixels in each direction.
    radius: i32,
    // See TEXTURE_VARIANCE in surroundings.rs.
    variance: f32,
    // Only for details.wgsl.
    wide_radius: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var photo: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

// Same as in surroundings.rs.
const DARKEST: f32 = 0.000244140625;

fn brightness(at: vec2i) -> f32 {
    return log2(max(dot(u.luminance.rgb, textureLoad(photo, at, 0).rgb), DARKEST));
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let center = vec2i(position.xy);
    // Smaller at the borders of the photo. A lopsided one would find a detail
    // wherever the brightness only rises or falls.
    let room = min(center, vec2i(textureDimensions(photo)) - 1 - center);
    let radius = min(vec2i(u.radius), room);
    let first = center - radius;
    let last = center + radius;
    let own = brightness(center);
    // Of the differences to the pixel, which are small and keep the precision.
    var sum = 0.0;
    var squares = 0.0;
    for (var y = first.y; y <= last.y; y++) {
        for (var x = first.x; x <= last.x; x++) {
            let v = brightness(vec2i(x, y)) - own;
            sum += v;
            squares += v * v;
        }
    }
    let size = last - first + 1;
    let count = f32(size.x * size.y);
    let mean = sum / count;
    let variance = max(squares / count - mean * mean, 0.0);
    let slope = variance / (variance + u.variance);
    return vec4f(slope, (1.0 - slope) * (own + mean), own, 1.0);
}
