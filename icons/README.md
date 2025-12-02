This folder contains the icon assets for the Paper Buddy extension.

- `paper-buddy.svg` — primary vector icon (128x128 viewBox). Use this for editing and generating PNG sizes.

Notes:
- Chrome extensions traditionally require PNG icons for some places; if you see rendering issues, generate PNGs from this SVG (recommended sizes: 16, 32, 48, 128) and update `manifest.json` to point to the PNG paths (or add an `icons` object with sized entries).
- To generate PNGs locally, you can use an image editor or a command-line tool such as ImageMagick:

  magick convert icons/paper-buddy.svg -resize 128x128 icons/128.png
  magick convert icons/paper-buddy.svg -resize 48x48 icons/48.png
  magick convert icons/paper-buddy.svg -resize 32x32 icons/32.png
  magick convert icons/paper-buddy.svg -resize 16x16 icons/16.png
