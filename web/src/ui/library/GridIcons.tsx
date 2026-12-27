import { CloudAlert, CloudUpload, Image, ImageOff } from 'lucide-react';
import { ICON } from '../icon.ts';

/** The icons that library/grid.ts puts on photos, by their id. */
export function GridIcons() {
  return (
    <svg style={{ display: 'none' }} aria-hidden="true">
      <CloudUpload {...ICON} id="icon-cloud-upload" size="100%" />
      <CloudAlert {...ICON} id="icon-cloud-alert" size="100%" />
      <Image {...ICON} id="icon-image" size="100%" />
      <ImageOff {...ICON} id="icon-image-off" size="100%" />
    </svg>
  );
}
