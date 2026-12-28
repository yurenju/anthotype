//! The directories of a TIFF, without reading what the entries point to. Nothing
//! in here trusts the lengths in the file.

pub struct Directory<'a> {
    file: &'a [u8],
    is_little: bool,
    at: usize,
}

pub struct Entry<'a> {
    pub tag: u16,
    position: usize,
    kind: u16,
    count: u32,
    directory: &'a Directory<'a>,
}

impl<'a> Directory<'a> {
    const FIRST: usize = 4;

    /// `None` when it is not a TIFF.
    pub fn first(file: &'a [u8]) -> Option<Self> {
        let is_little = file.starts_with(b"II*\0");
        if !is_little && !file.starts_with(b"MM\0*") {
            return None;
        }
        let start = Self {
            file,
            is_little,
            at: 0,
        };
        start.at(start.long(Self::FIRST)? as usize)
    }

    /// Another one in the same file.
    pub fn at(&self, at: usize) -> Option<Self> {
        let directory = Self { at, ..*self };
        directory.short(at)?;
        Some(directory)
    }

    pub fn is_little(&self) -> bool {
        self.is_little
    }

    fn short(&self, at: usize) -> Option<u16> {
        let bytes = self.file.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if self.is_little {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        })
    }

    fn long(&self, at: usize) -> Option<u32> {
        let bytes = self.file.get(at..at.checked_add(4)?)?.try_into().ok()?;
        Some(if self.is_little {
            u32::from_le_bytes(bytes)
        } else {
            u32::from_be_bytes(bytes)
        })
    }

    pub fn entries(&self) -> impl Iterator<Item = Entry<'_>> {
        let count = usize::from(self.short(self.at).unwrap_or(0));
        (0..count).map_while(move |i| {
            let position = self.at.checked_add(2 + 12 * i)?;
            // The whole entry is there.
            self.long(position.checked_add(8)?)?;
            Some(Entry {
                tag: self.short(position)?,
                position,
                kind: self.short(position + 2)?,
                count: self.long(position + 4)?,
                directory: self,
            })
        })
    }

    pub fn entry(&self, tag: u16) -> Option<Entry<'_>> {
        self.entries().find(|entry| entry.tag == tag)
    }

    /// The first value.
    pub fn number(&self, tag: u16) -> Option<u32> {
        self.entry(tag)?.numbers()?.next()
    }

    /// All values, or none when the entry is missing or damaged.
    pub fn numbers(&self, tag: u16) -> Vec<u32> {
        let entry = self.entry(tag);
        let numbers = entry.as_ref().and_then(Entry::numbers);
        numbers.map_or_else(Vec::new, Iterator::collect)
    }
}

impl<'a> Entry<'a> {
    fn value_size(&self) -> u64 {
        /// Bytes of one value for each type, from TIFF 6.0. Others count as bytes.
        const SIZES: [u64; 14] = [1, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
        *SIZES.get(usize::from(self.kind)).unwrap_or(&1)
    }

    /// The length of the value.
    pub fn bytes(&self) -> u64 {
        u64::from(self.count) * self.value_size()
    }

    /// Tag, type and count, as they are in the file.
    pub fn header(&self) -> &'a [u8] {
        &self.directory.file[self.position..self.position + 8]
    }

    /// The value when it is short, or else where it is.
    pub fn inline(&self) -> &'a [u8] {
        &self.directory.file[self.position + 8..self.position + 12]
    }

    /// The value, when all of it is there.
    pub fn value(&self) -> Option<&'a [u8]> {
        let length = usize::try_from(self.bytes()).ok()?;
        let inside = self.position + 8;
        let at = if length <= 4 {
            inside
        } else {
            self.directory.long(inside)? as usize
        };
        self.directory.file.get(at..at.checked_add(length)?)
    }

    /// Of a type for numbers without a sign or a fraction.
    fn numbers(&self) -> Option<impl Iterator<Item = u32> + 'a> {
        if !matches!(self.kind, 1 | 3 | 4 | 13) {
            return None;
        }
        let is_little = self.directory.is_little;
        let values = self.value()?.chunks_exact(self.value_size() as usize);
        Some(values.map(move |bytes| {
            let add = |sum: u32, byte: &u8| (sum << 8) | u32::from(*byte);
            if is_little {
                bytes.iter().rev().fold(0, add)
            } else {
                bytes.iter().fold(0, add)
            }
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One entry with two numbers that are stored after the directory.
    fn file(is_little: bool, count: u32) -> Vec<u8> {
        let short = |v: u16| {
            if is_little {
                v.to_le_bytes()
            } else {
                v.to_be_bytes()
            }
        };
        let long = |v: u32| {
            if is_little {
                v.to_le_bytes()
            } else {
                v.to_be_bytes()
            }
        };
        [
            if is_little { &b"II"[..] } else { b"MM" },
            &short(42),
            &long(8),
            &short(1),
            &short(258),
            &short(4),
            &long(count),
            &long(26),
            &long(0),
            &long(8),
            &long(70_000),
        ]
        .concat()
    }

    #[test]
    fn numbers_in_both_byte_orders() {
        for is_little in [true, false] {
            let file = file(is_little, 2);
            let directory = Directory::first(&file).unwrap();
            assert_eq!(directory.numbers(258), [8, 70_000]);
            assert_eq!(directory.number(258), Some(8));
            assert_eq!(directory.number(259), None);
        }
    }

    #[test]
    fn impossible_lengths_are_not_followed() {
        let long = file(true, u32::MAX);
        let directory = Directory::first(&long).unwrap();
        assert!(directory.entry(258).unwrap().value().is_none());
        assert!(directory.numbers(258).is_empty());
        let mut far = file(true, 2);
        far[4..8].fill(0xff);
        assert!(Directory::first(&far).is_none());
        let cut = &file(true, 2)[..15];
        assert_eq!(Directory::first(cut).unwrap().entries().count(), 0);
    }
}
