# Myharness's logo

![Myharness](logo.svg)

Myharness's logo is a bot mark, frozen. It is the mark the generator draws for the seed `stuntshot-keeper`: three pieces on a 4x4 grid in Pi's coral, blue and yellow, on Pi's navy tile with its grid and crosshair ticks. The logo is written out cell by cell in [build.ts](build.ts), so it does not depend on the mark generator or on any bot's `mark_seed`. Rerolling that bot, or changing how marks are generated, leaves the logo as it is.

```
. . Y .      C  coral   #ef8a7e
. C Y .      B  blue    #4a9bc2
. C B .      Y  yellow  #f1bd59
C C B B      tile #161b27 · grid #232a38 · ticks #39414f
```

On the light tile the colours are mixed 20 percent toward ink (`#c5746a`, `#4181a0`, `#c69d4c`) on cream `#f3eee4`, as for light-theme marks.

## Files

Run `npm run icon` from the source root after editing `packages/app/icon/build.ts`;
never edit its generated outputs by hand. On the Linux build host, first run
plain `npm ci` to install the locked Electron runtime and ensure `xvfb-run` and
`xauth` are installed (included in the supplied VM). The build uses that local
Electron to rasterize SVGs, and writes PNG-backed ICNS containers with standard
and Retina sizes. It uses a disposable browser profile, with no network content.
On macOS the existing `sips` and `iconutil` path is unchanged. Rasterizers can
produce different PNG bytes while preserving the artwork, dimensions and paths.

For the paired desktop app, customize the host artwork (`HOST_GLYPH` and
`THEMES.host`), not just `GLYPH`: its Dock/Finder icon is `host.icns` and its
menu-bar images are `host-tray.png` and `host-tray@2x.png`. Keep the generator
reproducible, run it, inspect the generated images, then rebuild the Mac app in
the Linux host. Install only through the usual person-approved pull and Apple
signature-verification flow; icon generation itself never installs or opens it.

Run the Linux regression with
`node test/support/run-tests.ts test/icon-build.test.ts`. It generates into a disposable
tree and checks all PNG dimensions and ICNS entries without changing these assets.

| File | What it is | Used by |
|---|---|---|
| `myharness.svg` | The macOS app icon: the tile at 824 on a 1024 canvas, macOS corner radius, faint rim | The source for the PNG and `.icns` |
| `myharness.icns` | The app icon at 16–1024 px; 32 px and below drop the grid, as marks do at sidebar sizes | Retained source artwork; the paired app uses `host.icns` |
| `myharness.png` | The app icon at 1024 px | Retained source artwork; the paired app uses `host.png` |
| `tray.png`, `tray@2x.png` | The glyph alone, on whole pixels | The menu bar icon |
| `favicon.svg` | The logo tile without the grid | The served renderer’s favicon |
| `host.svg`, `host.png`, `host.icns` | myharness's app icon (the app for the host VM): the mark of the `know-your-harness` bot, frozen like Myharness's logo (the 4x4 glyph is written out cell by cell in [build.ts](build.ts), rose `#e46f8a`, teal `#58b7c9`, lemon `#e8d36a`, from the generator's seed `know-your-harness`), on the standard dark bot-mark tile | The paired app's Dock and Finder icon; `npm run app:host` |
| `host-tray.png`, `host-tray@2x.png` | That glyph alone, on whole pixels | myharness's menu bar icon, told apart from Myharness's by its shape |
| `logo.svg`, `logo-light.svg` | The logo tile with the grid, dark and light | Docs, the README, anywhere else the logo appears |
