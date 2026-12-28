// Sensor samples to balanced samples, still one color per pixel. Runs on one
// tile of the photo at a time. `last_stage` stops early for --dump-stages.

struct Uniforms {
    // Indexed by row % 2 * 2 + column % 2 on the sensor.
    black: vec4f,
    scale: vec4f,
    balance: vec4f,
    // Sensor position of the first texel of the output and of the samples.
    output_origin: vec2i,
    samples_origin: vec2i,
    // Active area on the sensor: first position and size.
    active_origin: vec2i,
    active_size: vec2i,
    // Position of the first gain point and points per unit, as fractions of
    // the active area.
    gain_origin: vec2f,
    gain_density: vec2f,
    // 0: normalize, 1: + lens shading, 2: + white balance, 3: + highlights.
    last_stage: u32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var samples: texture_2d<u32>;
@group(0) @binding(2) var gains: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

// Mirrors positions outside the active area back into it. Mirroring around
// the edge pixel keeps the color pattern intact. A tiny photo needs more than
// one turn.
fn mirror(p: vec2i) -> vec2i {
    let last = u.active_size - 1;
    let period = max(2 * last, vec2i(1));
    let q = abs(p - u.active_origin) % period;
    return u.active_origin + last - abs(last - q);
}

fn position_index(p: vec2i) -> i32 {
    return (p.y & 1) * 2 + (p.x & 1);
}

fn normalized(p: vec2i) -> f32 {
    let i = position_index(p);
    let sample = f32(textureLoad(samples, p - u.samples_origin, 0).r);
    return (sample - u.black[i]) * u.scale[i];
}

fn gain(p: vec2i) -> f32 {
    let i = position_index(p);
    let last = vec2f(textureDimensions(gains)) - 1.0;
    let at = (vec2f(p - u.active_origin) + 0.5) / vec2f(u.active_size);
    let grid = clamp((at - u.gain_origin) * u.gain_density, vec2f(0.0), last);
    let low = vec2i(grid);
    let high = min(low + 1, vec2i(last));
    let f = grid - vec2f(low);
    let top = mix(textureLoad(gains, low, 0)[i], textureLoad(gains, vec2i(high.x, low.y), 0)[i], f.x);
    let bottom = mix(textureLoad(gains, vec2i(low.x, high.y), 0)[i], textureLoad(gains, high, 0)[i], f.x);
    return mix(top, bottom, f.y);
}

fn balanced(p: vec2i, value: f32) -> f32 {
    return value * gain(p) * u.balance[position_index(p)];
}

// Red: the value. Green: how much of it is blown out, from 0 to 1.
@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let p = vec2i(position.xy) + u.output_origin;
    let center = mirror(p);
    let value = normalized(center);
    if u.last_stage == 0u {
        return vec4f(value, 0.0, 0.0, 1.0);
    }
    if u.last_stage == 1u {
        return vec4f(value * gain(center), 0.0, 0.0, 1.0);
    }
    if u.last_stage == 2u {
        return vec4f(balanced(center, value), 0.0, 0.0, 1.0);
    }
    // A blown channel stops at the white level while the others keep rising,
    // so the color drifts to magenta. The 3 x 3 neighborhood holds all three
    // colors: when any is blown, all move to the brightest, which is neutral.
    var fullest = 0.0;
    var brightest = 0.0;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let q = mirror(p + vec2i(x, y));
            let v = normalized(q);
            fullest = max(fullest, v);
            brightest = max(brightest, balanced(q, v));
        }
    }
    let blown = smoothstep(0.96, 0.995, fullest);
    return vec4f(mix(balanced(center, value), brightest, blown), blown, 0.0, 1.0);
}
