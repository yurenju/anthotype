# anthotype

An open-source photo editor and library, meant to replace Lightroom. You host it yourself on your own Cloudflare account and use it as a PWA on desktop and mobile.

**Status:** early development. You can already [deploy it](docs/deploy.md) to back up and browse your photos, and edit single RAW, JPEG, TIFF, PNG, WebP, AVIF and HEIC files. Edits stay on the device, also without a network; syncing them is still to come. See the [roadmap](docs/roadmap.md) for what is next. Both documents are in Traditional Chinese.

## License

[MIT](LICENSE)

HEIC pictures are compressed with HEVC, which is covered by patents in many countries. The licenses of this project and of the decoder it uses ([heic-rs](https://crates.io/crates/heic-rs), MIT or Apache-2.0) cover the code, and give you no license for the patents on HEVC. If you publish a copy of anthotype, check whether you need one. The decoder is a separate file, `web-heic`, which a browser only downloads when someone opens or imports a HEIC.
