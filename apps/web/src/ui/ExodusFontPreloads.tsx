import interLatinUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import { preload } from "react-dom";
import notoPrimaryUrl from "../fonts/noto-sans-sc/noto-sans-sc-0.woff2?url";

export function ExodusFontPreloads() {
  for (const href of [interLatinUrl, notoPrimaryUrl]) {
    preload(href, { as: "font", type: "font/woff2", crossOrigin: "anonymous" });
  }
  return null;
}
