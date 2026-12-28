// Second half of the guided filter: how much brighter each pixel is than the
// lines around it say (red). Then how much brighter that is than what is in a
// large neighborhood (green). Blue and alpha are the same without the grain.

struct Uniforms {
    luminance: vec4f,
    // Pixels in each direction.
    radius: i32,
    variance: f32,
    // Of the large neighborhood, as a share of the longest side.
    wide_radius: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var photo_lines: texture_2d<f32>;
// Brightness of a small copy of the photo, in stops.
@group(0) @binding(2) var small: texture_2d<f32>;
@group(0) @binding(3) var denoised_lines: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

// Differences of about this many stops count most. Much larger ones are edges
// between two things, not details of one, and count as nothing.
const DETAIL_STOPS: f32 = 0.6;

// How much brighter than its surroundings a place with this brightness is. Like
// a bilateral filter, it only looks at what is about as bright, so there is no
// halo next to a strong edge.
fn larger_detail(at: vec2f, own: f32) -> f32 {
    let size = vec2f(textureDimensions(small));
    let center = at * size;
    let radius = max(size.x, size.y) * u.wide_radius;
    let first = vec2i(max(floor(center - radius), vec2f(0.0)));
    let last = vec2i(min(floor(center + radius), size - 1.0));
    var sum = 0.0;
    var total = 0.0;
    for (var y = first.y; y <= last.y; y++) {
        for (var x = first.x; x <= last.x; x++) {
            let away = (vec2f(f32(x), f32(y)) + 0.5 - center) / radius;
            let near = max(1.0 - dot(away, away), 0.0);
            let weight = near * near;
            let more = own - textureLoad(small, vec2i(x, y), 0).r;
            let share = more / DETAIL_STOPS;
            sum += weight * more * exp(-0.5 * share * share);
            total += weight;
        }
    }
    return sum / max(total, 1e-6);
}

fn details_of(lines: texture_2d<f32>, position: vec2f) -> vec2f {
    let size = vec2i(textureDimensions(lines));
    let center = vec2i(position);
    let radius = min(vec2i(u.radius), min(center, size - 1 - center));
    let first = center - radius;
    let last = center + radius;
    var sum = vec2f(0.0);
    for (var y = first.y; y <= last.y; y++) {
        for (var x = first.x; x <= last.x; x++) {
            sum += textureLoad(lines, vec2i(x, y), 0).rg;
        }
    }
    let count = last - first + 1;
    let line = sum / f32(count.x * count.y);
    let own = textureLoad(lines, center, 0).b;
    let around = line.x * own + line.y;
    let larger = larger_detail(position / vec2f(size), around);
    return vec2f(own - around, larger);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return vec4f(details_of(photo_lines, position.xy), details_of(denoised_lines, position.xy));
}
