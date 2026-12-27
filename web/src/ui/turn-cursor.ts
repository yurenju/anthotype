/**
 * A bent arrow with two heads, drawn for right above the frame. The browser
 * paints cursors outside of the page, so the colors cannot be variables: white
 * with a black edge can be seen on every photo.
 */
const picture = (degrees: number): string => {
  const arrow =
    '<path d="M5 17C5 7 23 7 23 17"/><path d="M1.8 13.5 5 17.5 9 14.3M26.2 13.5 23 17.5 19 14.3"/>';
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"',
    ' fill="none" stroke-linecap="round" stroke-linejoin="round">',
    `<g transform="rotate(${degrees} 14 14)">`,
    `<g stroke="#000" stroke-width="5">${arrow}</g>`,
    `<g stroke="#fff" stroke-width="2">${arrow}</g>`,
    '</g></svg>',
  ].join('');
};

const STEP = 10;

/** For a pointer around the frame: 0 is above it, and 90 at its right. */
export function turnCursor(degrees: number): string {
  // In steps, so that the browser does not get a new picture for every move.
  const rounded = (((Math.round(degrees / STEP) * STEP) % 360) + 360) % 360;
  return `url("data:image/svg+xml,${encodeURIComponent(picture(rounded))}") 14 14, grab`;
}
