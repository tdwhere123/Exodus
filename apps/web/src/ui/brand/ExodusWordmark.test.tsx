import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  EXODUS_WORDMARK_HEIGHTS,
  EXODUS_WORDMARK_METADATA,
  EXODUS_WORDMARK_VARIANTS,
  ExodusWordmark,
  type ExodusWordmarkSize,
} from "./ExodusWordmark";
import { WORDMARK_GEOMETRY } from "./wordmarkPaths";

const SIZES: readonly ExodusWordmarkSize[] = ["compact", "display"];

function attribute(html: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"]*)"`, "u").exec(html)?.[1];
}

describe("ExodusWordmark", () => {
  it("offers three lowercase hands and the uppercase comparison", () => {
    expect(EXODUS_WORDMARK_VARIANTS).toEqual(["l1", "l2", "l3", "a2"]);
    for (const variant of EXODUS_WORDMARK_VARIANTS) {
      const metadata = EXODUS_WORDMARK_METADATA[variant];
      expect(metadata.label.length).toBeGreaterThan(0);
      expect(metadata.note.length).toBeGreaterThan(0);
    }
    expect(attribute(renderToStaticMarkup(<ExodusWordmark />), "data-variant")).toBe("l2");
  });

  it("keeps each variant's nib outline self-contained, curved and under 3 KB", () => {
    for (const variant of EXODUS_WORDMARK_VARIANTS) {
      const { d, width, height } = WORDMARK_GEOMETRY[variant];
      expect(new TextEncoder().encode(d).length, variant).toBeLessThan(3 * 1024);
      expect(d).toMatch(/^M[\d.]/u);
      expect(d).toMatch(/[qQ]/u);
      expect(d.match(/z/gu)?.length ?? 0, variant).toBeGreaterThanOrEqual(6);
      expect(d).not.toMatch(/[^MmLlQqTtAaZz\d.\s-]/u);
      expect(width / height).toBeGreaterThan(2);
    }
  });

  it("renders every variant at both sizes as an accessible currentColor svg", () => {
    for (const variant of EXODUS_WORDMARK_VARIANTS) {
      for (const size of SIZES) {
        const html = renderToStaticMarkup(<ExodusWordmark variant={variant} size={size} />);
        const geometry = WORDMARK_GEOMETRY[variant];
        expect(html.startsWith("<svg")).toBe(true);
        expect(html).not.toContain("<text");
        expect(attribute(html, "viewBox")).toBe(`0 0 ${geometry.width} ${geometry.height}`);
        expect(attribute(html, "fill")).toBe("currentColor");
        expect(attribute(html, "height")).toBe(String(EXODUS_WORDMARK_HEIGHTS[size]));
        expect(attribute(html, "role")).toBe("img");
        expect(attribute(html, "aria-label")).toBe("Exodus");
        expect(attribute(html, "aria-hidden")).toBeUndefined();
        expect(attribute(html, "d")).toBe(geometry.d);
        expect(attribute(html, "fill-rule")).toBe("nonzero");
        expect(attribute(html, "data-size")).toBe(size);
        expect(attribute(html, "data-variant")).toBe(variant);
      }
    }
  });

  it("thickens hairlines only at compact topbar size", () => {
    const compact = renderToStaticMarkup(<ExodusWordmark variant="l2" />);
    expect(attribute(compact, "stroke")).toBe("currentColor");
    expect(attribute(compact, "stroke-width")).toBe(String(WORDMARK_GEOMETRY.l2.compactStroke));
    expect(compact).toContain("h-[17px]");

    const display = renderToStaticMarkup(<ExodusWordmark variant="l2" size="display" />);
    expect(attribute(display, "stroke")).toBeUndefined();
    expect(display).toContain("h-9");
  });

  it("hides from assistive technology when decorative", () => {
    const html = renderToStaticMarkup(<ExodusWordmark decorative className="text-current" />);
    expect(attribute(html, "aria-hidden")).toBe("true");
    expect(attribute(html, "role")).toBeUndefined();
    expect(attribute(html, "aria-label")).toBeUndefined();
    expect(html).toContain("text-current");
  });
});
