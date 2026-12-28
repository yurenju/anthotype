// Averages the area of the source that each pixel of a smaller picture covers.
// The source is a tile of the full-size photo, or of the finished picture.

struct Uniforms {
    // Position of the smaller picture's corner, on the sensor for a photo and in
    // the source for a finished picture, and pixels there per pixel.
    crop_origin: vec2f,
    scale: vec2f,
    // Position of the first texel of the source, likewise.
    source_origin: vec2i,
    // 1 when the source is a finished picture, with sRGB encoded values. Those
    // are averaged as light, or fine lines and small lights would get darker.
    is_display: u32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var source: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

fn srgb_decode(v: vec4f) -> vec4f {
    let light = select(pow((v.rgb + 0.055) / 1.055, vec3f(2.4)), v.rgb / 12.92, v.rgb <= vec3f(0.04045));
    return vec4f(light, v.a);
}

fn srgb_encode(light: vec4f) -> vec4f {
    let v = light.rgb;
    let encoded = select(1.055 * pow(v, vec3f(1.0 / 2.4)) - 0.055, v * 12.92, v <= vec3f(0.0031308));
    return vec4f(encoded, light.a);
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
            var value = textureLoad(source, at, 0);
            if u.is_display == 1u {
                value = srgb_decode(value);
            }
            sum += value * weight;
            total += weight;
        }
    }
    if u.is_display == 1u {
        return srgb_encode(sum / total);
    }
    return sum / total;
}
