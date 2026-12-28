/// Formats that are not RAW. TIFF is missing, because most RAW files have the same
/// form.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Format {
    Jpeg,
    Png,
    Webp,
    Gif,
    Avif,
    Heic,
    JpegXl,
}

impl Format {
    pub fn of(file: &[u8]) -> Option<Self> {
        if file.starts_with(&[0xff, 0xd8, 0xff]) {
            return Some(Self::Jpeg);
        }
        if file.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Some(Self::Png);
        }
        if file.starts_with(b"RIFF") && file.get(8..12) == Some(b"WEBP") {
            return Some(Self::Webp);
        }
        if file.starts_with(b"GIF8") {
            return Some(Self::Gif);
        }
        if file.starts_with(&[0xff, 0x0a]) || file.starts_with(b"\0\0\0\x0cJXL ") {
            return Some(Self::JpegXl);
        }
        // Canon's CR3 has the same form, and another brand.
        if file.get(4..8) == Some(b"ftyp") {
            return match file.get(8..12)? {
                b"avif" | b"avis" => Some(Self::Avif),
                b"heic" | b"heix" | b"heim" | b"heis" | b"hevc" | b"hevx" | b"mif1" | b"msf1" => {
                    Some(Self::Heic)
                }
                _ => None,
            };
        }
        None
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Jpeg => "JPEG",
            Self::Png => "PNG",
            Self::Webp => "WebP",
            Self::Gif => "GIF",
            Self::Avif => "AVIF",
            Self::Heic => "HEIC",
            Self::JpegXl => "JPEG XL",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_content_tells_the_format() {
        let files: [(&[u8], Option<Format>); 9] = [
            (b"\xff\xd8\xff\xe1", Some(Format::Jpeg)),
            (b"\x89PNG\r\n\x1a\n", Some(Format::Png)),
            (b"RIFF\x10\0\0\0WEBPVP8 ", Some(Format::Webp)),
            (b"RIFF\x10\0\0\0WAVE", None),
            (b"\0\0\0\x18ftypheic", Some(Format::Heic)),
            (b"\0\0\0\x18ftypavif", Some(Format::Avif)),
            (b"\0\0\0\x18ftypcrx ", None),
            (b"II*\0", None),
            (b"", None),
        ];
        for (file, format) in files {
            assert_eq!(Format::of(file), format, "{file:?}");
        }
    }
}
