# Brand icons

Exodus brand icons are deterministically generated from `scripts/lib/icon-export.ts` across two brands (`development` and `production`):

- **Production (`assets/prod/exodus-prod-*`)**: Liquid Obsidian superellipse (`0°` horizontal sculpted liquid-crystal `exodus` wordmark from `L2 · Cursiva`; micro browser favicons at `16–32px` and `favicon.svg` switch to the same SVG's pointed-pen `ex` ligature).
- **Development (`assets/dev/exodus-dev-*`)**: Warm `Ember` draft-grid paper under a liquid glass rim with `0°` horizontal `exodus` ink and vector `DEV` capsule (`ex` ligature + warm terracotta dot at `16–32px`).

## Regenerating and verifying icons

Run these commands from the repository root on any platform (Linux, macOS, or Windows):

- `vp run icons:export`: regenerates all tracked `prod` and `dev` SVG, iOS/Linux `1024×1024` PNG, macOS `1024×1024` PNG (`824×824` body inset `100px` with native shadow), Windows multi-size `.ico`, Web PNG/ICO/SVG assets, Icon Composer `.icon` layer sources, and copies development web icons into `apps/web/public/`.
- `vp run icons:check`: verifies that every tracked icon asset and `apps/web/public/` copy matches its canonical generator byte-for-byte without modifying files.
- `vp run icons:export:android`: regenerates `apps/mobile/assets/android-icon-*`, `android-notification-icon.png`, and `android-splash-icon-{dev,prod}.png` inside Android's `72dp/108dp` adaptive safe zone.

Do not edit generated `.png` or `.ico` files by hand; update `scripts/lib/icon-export.ts` and rerun `vp run icons:export` and `vp run icons:export:android`.
