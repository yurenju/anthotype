// Averages the area of the full-size photo that each preview pixel covers.

struct Uniforms {
    // Sensor position of the preview's corner, and sensor pixels per pixel.
    crop_origin: vec2f,
    scale: vec2f,
    // Sensor position of the first texel of the source.
    source_origin: vec2i,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var source: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let start = u.crop_origin + floor(position.xy) * u.scale;
    let end = start + u.scale;
    let size = vec2i(textureDimensions(source));
    var sum = vec4f(0.0);
    var total = 0.0;
    for (var y = i32(floor(start.y)); f32(y) < end.y; y++) {
        let height = min(end.y, f32(y) + 1.0) - max(start.y, f32(y));
        for (var x = i32(floor(start.x)); f32(x) < end.x; x++) {
            let width = min(end.x, f32(x) + 1.0) - max(start.x, f32(x));
            let weight = width * height;
            // Rounding can add a sliver past the edge. Its weight is near 0.
            let at = clamp(vec2i(x, y) - u.source_origin, vec2i(0), size - 1);
            sum += textureLoad(source, at, 0) * weight;
            total += weight;
        }
    }
    return sum / total;
}
