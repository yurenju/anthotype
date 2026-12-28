import { useEffect, useRef } from 'react';
import { useEditor } from '../app.ts';
import { cropOf } from '../crop-editing.ts';
import { boxOf } from '../crop.ts';
import { placing } from '../mask-drag.ts';
import { coverage } from '../masks.ts';
import type { Mask } from '../params.ts';
import { FITTED, fit } from '../view.ts';
import styles from './MaskPanel.module.css';

// Grays of the picture, where nothing and all of the mask applies.
const DARKEST = 70;
const BRIGHTEST = 235;

/** Where a mask is in the picture. `size` is the long side. */
export function MaskThumbnail({ mask, size }: { mask: Mask; size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const photo = useEditor((state) => state.photo);
  const crop = useEditor((state) => state.params.crop);
  const params = useEditor((state) => state.params);
  const current = cropOf({ photo, params });
  const fitted = fit(boxOf(current.crop, current.photo), { width: size, height: size }, 0);
  const width = Math.max(Math.round(fitted.width), 1);
  const height = Math.max(Math.round(fitted.height), 1);
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    const { crop, photo: whole } = cropOf({ photo, params });
    const { toPhoto } = placing(crop, whole, { view: FITTED, fitted: { width, height } });
    const image = context.createImageData(width, height);
    for (let i = 0; i < width * height; i++) {
      const at = { x: (i % width) + 0.5 - width / 2, y: Math.floor(i / width) + 0.5 - height / 2 };
      const gray = DARKEST + (BRIGHTEST - DARKEST) * coverage(mask, whole, toPhoto(at));
      image.data.set([gray, gray, gray, 255], i * 4);
    }
    context.putImageData(image, 0, 0);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- of the parameters, only the crop
  }, [mask.shapes, crop, photo, width, height]);
  return <canvas ref={canvas} className={styles.thumbnail} width={width} height={height} />;
}
