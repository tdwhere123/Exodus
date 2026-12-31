# Brand icons

Exodus brand icons are deterministically generated from `scripts/lib/icon-export.ts` across two brands (`development` and `production`):

- **Production (`assets/prod/exodus-prod-*`)**: Liquid Obsidian superellipse (`0°` horizontal sculpted liquid-crystal `exodus` wordmark from `L2 · Cursiva`; micro browser favicons at `16–32px` and `favicon.svg` switch to the same SVG's pointed-pen `ex` ligature).
- **Development (`assets/dev/exodus-dev-*`)**: Warm `Ember` draft-grid paper under a liquid glass rim with `0°` horizontal `exodus` ink and vector `DEV` capsule (`ex` ligature + warm terracotta dot at `16–32px`).

## Regenerating and verifying icons

Run these commands from the repository root on any platform (Linux, macOS, or Windows):

- `vp run icons:export`: regenerates all tracked `prod` and `dev` SVG, iOS/Linux `1024×1024` PNG, macOS `1024×1024` PNG (`824×824` body inset `100px` with native shadow), Windows multi-size `.ico`, Web PNG/ICO/SVG assets, Icon Composer `.icon` layer sources, and copies development web icons into `apps/web/public/`.
- `vp run icons:check`: verifies that every tracked icon asset and `apps/web/public/` copy matches its canonical generator byte-for-byte without modifying files.
- Run `node apps/web/scripts/capacitor-android-icons.mts` to regenerate the Capacitor Android launcher icons and splash screens. Add `--check` to verify them.

Regenerate tracked icons from their sources instead of editing the PNG or ICO files by hand.

## README screenshots

The WebP captures in `readme/` show the current built Web client with an isolated local demo conversation and the real onboarding and Bot wardrobe. Capture both UI languages and the narrow browser layout from the current app; do not substitute design mockups or capture a personal profile. The portrait lineup in the READMEs references the runtime posters directly. Replace outdated captures instead of accumulating versions.
