// Bayer to RGB with the linear 5 x 5 filters of Malvar, He and Cutler (2004),
// "High-quality linear interpolation for demosaicing of Bayer-patterned color
// images". Alpha carries how much of the pixel is blown out.

struct Uniforms {
    // Sensor position of the first texel of the output and of the mosaic.
    output_origin: vec2i,
    mosaic_origin: vec2i,
    // Position of the red filter in the 2 x 2 block.
    red: vec2i,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var mosaic: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let p = vec2i(position.xy) + u.output_origin;
    let at = p - u.mosaic_origin;
    let center = textureLoad(mosaic, at, 0).rg;
    let left = textureLoad(mosaic, at + vec2i(-1, 0), 0).rg;
    let right = textureLoad(mosaic, at + vec2i(1, 0), 0).rg;
    let up = textureLoad(mosaic, at + vec2i(0, -1), 0).rg;
    let down = textureLoad(mosaic, at + vec2i(0, 1), 0).rg;
    let corners = textureLoad(mosaic, at + vec2i(-1, -1), 0).r
        + textureLoad(mosaic, at + vec2i(1, -1), 0).r
        + textureLoad(mosaic, at + vec2i(-1, 1), 0).r
        + textureLoad(mosaic, at + vec2i(1, 1), 0).r;
    let far_x = textureLoad(mosaic, at + vec2i(-2, 0), 0).r + textureLoad(mosaic, at + vec2i(2, 0), 0).r;
    let far_y = textureLoad(mosaic, at + vec2i(0, -2), 0).r + textureLoad(mosaic, at + vec2i(0, 2), 0).r;
    let near_x = left.r + right.r;
    let near_y = up.r + down.r;
    let c = center.r;

    let green = (4.0 * c + 2.0 * (near_x + near_y) - far_x - far_y) / 8.0;
    let opposite = (6.0 * c + 2.0 * corners - 1.5 * (far_x + far_y)) / 8.0;
    let along_x = (5.0 * c + 4.0 * near_x - corners - far_x + 0.5 * far_y) / 8.0;
    let along_y = (5.0 * c + 4.0 * near_y - corners - far_y + 0.5 * far_x) / 8.0;

    let on_red_column = (p.x & 1) == u.red.x;
    let on_red_row = (p.y & 1) == u.red.y;
    var rgb: vec3f;
    if on_red_row && on_red_column {
        rgb = vec3f(c, green, opposite);
    } else if on_red_row {
        rgb = vec3f(along_x, c, along_y);
    } else if on_red_column {
        rgb = vec3f(along_y, c, along_x);
    } else {
        rgb = vec3f(opposite, green, c);
    }
    let blown = max(center.g, max(max(left.g, right.g), max(up.g, down.g)));
    // The filters overshoot next to blown areas, which would tint their edge.
    let peak = max(max(max(c, max(left.r, right.r)), max(up.r, down.r)), 0.0);
    return vec4f(mix(rgb, vec3f(peak), blown), blown);
}
