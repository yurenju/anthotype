//! The size that the decoder makes room for. heic-rs only tells the size of the part
//! that is shown, and a small part can belong to a picture that fits into no memory.

/// Width and height in a sequence parameter set, before anything is cut off. By
/// clause 7.3.2.2 of ITU-T H.265.
pub fn full_size(set: &[u8]) -> Option<(u32, u32)> {
    let bytes = unescape(set.get(2..)?);
    let mut bits = Bits { bytes, at: 0 };
    bits.number(4)?;
    let layers = bits.number(3)?;
    bits.number(1)?;
    // The profile and the level, and then which of them the layers have, too.
    bits.skip(88 + 8);
    let own: Vec<_> = (0..layers)
        .map(|_| Some((bits.number(1)?, bits.number(1)?)))
        .collect::<Option<_>>()?;
    if layers > 0 {
        bits.skip(2 * (8 - layers as usize));
    }
    for (profile, level) in own {
        bits.skip(88 * profile as usize + 8 * level as usize);
    }
    bits.exp_golomb()?;
    if bits.exp_golomb()? == 3 {
        bits.number(1)?;
    }
    Some((bits.exp_golomb()?, bits.exp_golomb()?))
}

/// After two zeros comes a 3 that does not count.
fn unescape(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    let mut zeros = 0;
    for &byte in bytes {
        if zeros >= 2 && byte == 3 {
            zeros = 0;
            continue;
        }
        zeros = if byte == 0 { zeros + 1 } else { 0 };
        out.push(byte);
    }
    out
}

struct Bits {
    bytes: Vec<u8>,
    at: usize,
}

impl Bits {
    fn skip(&mut self, count: usize) {
        self.at += count;
    }

    /// `count` is at most 31.
    fn number(&mut self, count: u32) -> Option<u32> {
        (0..count).try_fold(0, |number, _| {
            let byte = self.bytes.get(self.at / 8)?;
            let bit = byte >> (7 - self.at % 8) & 1;
            self.at += 1;
            Some(number << 1 | u32::from(bit))
        })
    }

    fn exp_golomb(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.number(1)? == 0 {
            zeros += 1;
            if zeros > 30 {
                return None;
            }
        }
        Some((1 << zeros) - 1 + self.number(zeros)?)
    }
}
