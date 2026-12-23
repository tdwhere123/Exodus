// @effect-diagnostics nodeBuiltinImport:off - verifies mobile source files use the shared typography scale on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const mobileSrcDir = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../src/mobile",
);

const INLINE_FIXED_FONT_SIZE_RE =
  /\bfontSize\s*:\s*(?:\d+(?:\.\d+)?\b|["'`]\d+(?:\.\d+)?(?:px|rem)["'`])/u;
const CSS_FIXED_FONT_SIZE_RE = /\bfont-size:\s*\d+(?:\.\d+)?(?:px|rem)\b/u;
const LOCAL_TYPE_SCALE_OVERRIDE_RE = /--(?:ex-text-[a-z-]+|m-type-[a-z-]+)\s*:/u;

function listMobileSourceFiles(extPattern: RegExp): string[] {
  return NodeFS.readdirSync(mobileSrcDir, { encoding: "utf8", recursive: true })
    .map((entry) => entry.replaceAll("\\", "/"))
    .filter((entry) => extPattern.test(entry))
    .toSorted();
}

describe("mobile typography scale guard", () => {
  it("forbids inline numeric or fixed px/rem fontSize literals under apps/web/src/mobile", () => {
    const violations: string[] = [];
    for (const relPath of listMobileSourceFiles(/\.(?:ts|tsx)$/u)) {
      const contents = NodeFS.readFileSync(NodePath.join(mobileSrcDir, relPath), "utf8");
      const lines = contents.split("\n");
      lines.forEach((line, index) => {
        if (INLINE_FIXED_FONT_SIZE_RE.test(line)) {
          violations.push(`${relPath}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it("forbids fixed CSS font-size literals and local --ex-text-* / --m-type-* scale overrides", () => {
    const violations: string[] = [];
    for (const relPath of listMobileSourceFiles(/\.css$/u)) {
      const contents = NodeFS.readFileSync(NodePath.join(mobileSrcDir, relPath), "utf8");
      const lines = contents.split("\n");
      lines.forEach((line, index) => {
        if (CSS_FIXED_FONT_SIZE_RE.test(line) || LOCAL_TYPE_SCALE_OVERRIDE_RE.test(line)) {
          violations.push(`${relPath}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
  it('resolves [data-mobile-slot="diff-mono"] to 12.5px under the <=767px shared typography scale', () => {
    const typographyCss = NodeFS.readFileSync(
      NodePath.resolve(mobileSrcDir, "../ui/typography.css"),
      "utf8",
    );
    const mobileBlock = typographyCss.match(
      /@media\s*\(max-width:\s*767px\)\s*\{[\s\S]*?\{([\s\S]*?)\}\s*\}/u,
    )?.[1];
    expect(mobileBlock, "expected @media (max-width: 767px) typography scale block").toBeTruthy();

    const sharedScale = new Map<string, number>();
    for (const match of (mobileBlock ?? "").matchAll(
      /(--ex-text-[a-z-]+):\s*(\d+(?:\.\d+)?)px;/gu,
    )) {
      const token = match[1];
      const px = Number.parseFloat(match[2] ?? "NaN");
      if (token && Number.isFinite(px)) sharedScale.set(token, px);
    }

    const mobileCss = NodeFS.readFileSync(NodePath.join(mobileSrcDir, "mobileR10.css"), "utf8");
    const diffMonoBody = mobileCss.match(
      /\[data-mobile-slot="diff-mono"\][^{]*\{([\s\S]*?)\}/u,
    )?.[1];
    expect(diffMonoBody, 'expected [data-mobile-slot="diff-mono"] rule').toBeTruthy();

    const fontSizeExpr = diffMonoBody?.match(/font-size:\s*([^;]+);/u)?.[1]?.trim();
    expect(fontSizeExpr).toBe("calc(var(--ex-text-caption) + 0.5px)");

    const calcMatch = fontSizeExpr?.match(
      /^calc\(var\((--ex-text-[a-z-]+)\)\s*([+-])\s*(\d+(?:\.\d+)?)px\)$/u,
    );
    expect(calcMatch).not.toBeNull();
    const basePx = sharedScale.get(calcMatch?.[1] ?? "");
    const deltaPx = Number.parseFloat(calcMatch?.[3] ?? "NaN");
    const resolvedPx =
      calcMatch?.[2] === "-" ? (basePx ?? NaN) - deltaPx : (basePx ?? NaN) + deltaPx;
    expect(resolvedPx).toBe(12.5);
  });
});
