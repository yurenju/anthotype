//! Reads lens shading from DNG `OpcodeList2`. Opcodes are always big-endian.

use anthotype_frame::GainMap;

const GAIN_MAP: u32 = 9;

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, len: usize) -> Option<&'a [u8]> {
        let (head, rest) = self.0.split_at_checked(len)?;
        self.0 = rest;
        Some(head)
    }

    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_be_bytes(self.take(4)?.try_into().ok()?))
    }

    fn f64(&mut self) -> Option<f64> {
        Some(f64::from_be_bytes(self.take(8)?.try_into().ok()?))
    }

    fn f32(&mut self) -> Option<f32> {
        Some(f32::from_be_bytes(self.take(4)?.try_into().ok()?))
    }
}

/// One GainMap opcode. Rows and columns count from the active area.
struct Opcode {
    top: u32,
    left: u32,
    bottom: u32,
    right: u32,
    row_pitch: u32,
    column_pitch: u32,
    rows: u32,
    columns: u32,
    spacing: [f64; 2],
    origin: [f64; 2],
    gains: Vec<f32>,
}

impl Opcode {
    fn read(data: &[u8]) -> Option<Self> {
        let mut r = Reader(data);
        let [top, left, bottom, right, _plane, _planes] = array(|| r.u32())?;
        let [row_pitch, column_pitch, rows, columns] = array(|| r.u32())?;
        let [spacing_y, spacing_x, origin_y, origin_x] = array(|| r.f64())?;
        let map_planes = r.u32()? as usize;
        let points = (rows as usize).checked_mul(columns as usize)?;
        if points == 0 || map_planes == 0 || points > r.0.len() {
            return None;
        }
        let mut gains = Vec::with_capacity(points);
        for _ in 0..points {
            // Bayer data has one plane, so only the first map plane matters.
            gains.push(r.f32()?);
            r.take((map_planes - 1) * 4)?;
        }
        Some(Self {
            top,
            left,
            bottom,
            right,
            row_pitch,
            column_pitch,
            rows,
            columns,
            spacing: [spacing_x, spacing_y],
            origin: [origin_x, origin_y],
            gains,
        })
    }

    /// Whether this is a map for all photosites of one or more positions in
    /// the 2 x 2 block. Maps for a part of the photo are not supported.
    fn is_whole(&self, [width, height]: [u32; 2]) -> bool {
        let whole = |start: u32, end: u32, pitch: u32, size: u32| {
            matches!(pitch, 1 | 2) && start < pitch && end.saturating_add(pitch) > size
        };
        whole(self.top, self.bottom, self.row_pitch, height)
            && whole(self.left, self.right, self.column_pitch, width)
    }

    fn covers(&self, row: u32, column: u32) -> bool {
        let hit = |start: u32, pitch: u32, at: u32| match pitch {
            1 => true,
            _ => start % 2 == at,
        };
        hit(self.top, self.row_pitch, row) && hit(self.left, self.column_pitch, column)
    }

    fn at(&self, x: f64, y: f64) -> f32 {
        let place = |v: f64, axis: usize, points: u32| {
            let last = f64::from(points - 1);
            let v = ((v - self.origin[axis]) / self.spacing[axis]).clamp(0.0, last);
            let v = if v.is_finite() { v } else { 0.0 };
            let low = v.floor();
            (
                low as usize,
                (low + 1.0).min(last) as usize,
                (v - low) as f32,
            )
        };
        let (x0, x1, fx) = place(x, 0, self.columns);
        let (y0, y1, fy) = place(y, 1, self.rows);
        let gain = |x, y| self.gains[y * self.columns as usize + x];
        let row = |y| gain(x0, y) + (gain(x1, y) - gain(x0, y)) * fx;
        row(y0) + (row(y1) - row(y0)) * fy
    }
}

fn array<T: Copy + Default, const N: usize>(mut read: impl FnMut() -> Option<T>) -> Option<[T; N]> {
    let mut out = [T::default(); N];
    for value in &mut out {
        *value = read()?;
    }
    Some(out)
}

/// Combines all gain maps into one grid. `active_origin` is the corner of the
/// active area on the sensor. Unsupported parts are described in `warnings`.
pub fn read_gain_map(
    data: &[u8],
    active_origin: [u32; 2],
    active_size: [u32; 2],
    warnings: &mut Vec<String>,
) -> Option<GainMap> {
    let mut opcodes = Vec::new();
    let mut r = Reader(data);
    for _ in 0..r.u32().unwrap_or(0) {
        let header = array::<u32, 4>(|| r.u32());
        let Some(([id, _, _, size], data)) =
            header.and_then(|header| Some((header, r.take(header[3] as usize)?)))
        else {
            warnings.push("OpcodeList2 is cut short".into());
            break;
        };
        let opcode = (id == GAIN_MAP).then(|| Opcode::read(data)).flatten();
        match opcode {
            Some(o) if o.is_whole(active_size) => opcodes.push(o),
            _ => warnings.push(format!(
                "OpcodeList2: opcode {id} ({size} bytes) not applied"
            )),
        }
    }

    let grid = opcodes.first()?;
    let mut gains = Vec::with_capacity(grid.gains.len());
    for row in 0..grid.rows {
        for column in 0..grid.columns {
            let x = grid.origin[0] + f64::from(column) * grid.spacing[0];
            let y = grid.origin[1] + f64::from(row) * grid.spacing[1];
            // Positions count from the sensor corner, opcodes from the active
            // area.
            gains.push([0, 1, 2, 3].map(|position: u32| {
                let sensor = [position % 2, position / 2];
                let [column, row] = [0, 1].map(|i| (sensor[i] + active_origin[i]) % 2);
                opcodes
                    .iter()
                    .filter(|o| o.covers(row, column))
                    .map(|o| o.at(x, y))
                    .product()
            }));
        }
    }
    Some(GainMap {
        columns: grid.columns,
        rows: grid.rows,
        origin: grid.origin,
        spacing: grid.spacing,
        gains,
    })
}
