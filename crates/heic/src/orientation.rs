//! From the turns in a HEIC to the numbers of EXIF.

use heic_rs::{Mirror, Rotation, Transform};

/// 1 to 8, or `None` when the picture is also cut.
pub fn from_transforms(transforms: &[Transform]) -> Option<u8> {
    // First the left and the right side may change places, and then it is turned to
    // the right this many times.
    let (mut is_mirrored, mut turns) = (false, 0);
    for transform in transforms {
        match transform {
            Transform::Crop(_) => return None,
            // To the left.
            Transform::Rotate(rotation) => {
                turns += match rotation {
                    Rotation::None => 0,
                    Rotation::Ccw90 => 3,
                    Rotation::Ccw180 => 2,
                    Rotation::Ccw270 => 1,
                }
            }
            Transform::Mirror(mirror) => {
                is_mirrored = !is_mirrored;
                turns = 4 - turns % 4;
                // The names follow a text that was corrected later: 0, which is this
                // one, stands for top and bottom. libheif and libavif do that, too.
                if *mirror == Mirror::LeftRight {
                    turns += 2;
                }
            }
        }
    }
    Some(match (is_mirrored, turns % 4) {
        (false, 0) => 1,
        (false, 1) => 6,
        (false, 2) => 3,
        (false, _) => 8,
        (true, 0) => 2,
        (true, 1) => 7,
        (true, 2) => 4,
        (true, _) => 5,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What libheif 1.23 writes for each orientation. The numbers in the file: turns to
    /// the left, and the axis of the mirror.
    #[test]
    fn the_numbers_are_the_same_as_in_libheif() {
        let files = [
            (1, None, None),
            (2, None, Some(1)),
            (3, Some(2), None),
            (4, None, Some(0)),
            (5, Some(3), Some(1)),
            (6, Some(3), None),
            (7, Some(3), Some(0)),
            (8, Some(1), None),
        ];
        for (orientation, turns, axis) in files {
            let turns = turns.map(|turns| {
                Transform::Rotate(match turns {
                    1 => Rotation::Ccw90,
                    2 => Rotation::Ccw180,
                    _ => Rotation::Ccw270,
                })
            });
            let mirror = axis.map(|axis| {
                Transform::Mirror(if axis == 0 {
                    Mirror::LeftRight
                } else {
                    Mirror::TopBottom
                })
            });
            let transforms: Vec<_> = turns.into_iter().chain(mirror).collect();
            assert_eq!(from_transforms(&transforms), Some(orientation));
        }
    }

    #[test]
    fn the_order_counts() {
        let left = Transform::Rotate(Rotation::Ccw90);
        let mirror = Transform::Mirror(Mirror::TopBottom);
        assert_eq!(from_transforms(&[left, mirror]), Some(7));
        assert_eq!(from_transforms(&[mirror, left]), Some(5));
        assert_eq!(from_transforms(&[mirror, left, left, mirror]), Some(3));
    }
}
