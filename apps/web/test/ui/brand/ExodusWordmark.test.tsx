import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  EXODUS_WORDMARK_HEIGHTS,
  EXODUS_WORDMARK_METADATA,
  EXODUS_WORDMARK_VARIANTS,
  ExodusWordmark,
  type ExodusWordmarkSize,
} from "~/ui/brand/ExodusWordmark";
import { WORDMARK_GEOMETRY } from "~/ui/brand/wordmarkPaths";

const SIZES: readonly ExodusWordmarkSize[] = ["compact", "display"];

function attribute(html: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"]*)"`, "u").exec(html)?.[1];
}

describe("ExodusWordmark", () => {
  it("ships and defaults to the locked L2 wordmark", () => {
    expect(EXODUS_WORDMARK_VARIANTS).toEqual(["l2"]);
    expect(Object.keys(WORDMARK_GEOMETRY)).toEqual(["l2"]);
    expect(Object.keys(EXODUS_WORDMARK_METADATA)).toEqual(["l2"]);
    expect(attribute(renderToStaticMarkup(<ExodusWordmark />), "data-variant")).toBe("l2");
  });

  it("keeps the nib outline self-contained, curved and under 3 KB", () => {
    const { d, width, height } = WORDMARK_GEOMETRY.l2;
    expect(new TextEncoder().encode(d).length).toBeLessThan(3 * 1024);
    expect(d).toMatch(/^M[\d.]/u);
    expect(d).toMatch(/[qQ]/u);
    expect(d.match(/z/gu)?.length ?? 0).toBeGreaterThanOrEqual(6);
    expect(d).not.toMatch(/[^MmLlQqTtAaZz\d.\s-]/u);
    expect(width / height).toBeGreaterThan(2);
  });

  it.each(SIZES)("renders the %s wordmark as an accessible currentColor svg", (size) => {
    const html = renderToStaticMarkup(<ExodusWordmark variant="l2" size={size} />);
    const geometry = WORDMARK_GEOMETRY.l2;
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
    expect(attribute(html, "data-variant")).toBe("l2");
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
