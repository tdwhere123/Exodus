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

The WebP captures in `readme/` use actual app UI and local demonstration content, never a personal profile or a generated imitation of the interface. `desk-*`, `mobile-*`, `onboarding-*`, and `wardrobe-*` are the source captures in English and Simplified Chinese. The mobile capture uses the current mobile chat surface rendered at a phone viewport, not a narrow desktop window or a physical-device test.

The READMEs use `showcase-*` (1920 × 1080, desktop and mobile in a single Grove-inspired scene) and `companions-*` (1920 × 990, cropped onboarding and wardrobe details in a warmer scene). The outdoor-toned paper textures, frames and soft shadows are presentation only; the UI is unmodified except for scaling and cropping. When refreshing the images, replace the corresponding source captures and compositions together, using both languages. Keep UI text and controls within the frame. The portrait lineup references the runtime posters directly.
