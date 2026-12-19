import { installKatex, isKatexInstalled } from "@exodus/shared/markdownWebHast";

let loading: Promise<void> | undefined;
let failed = false;

/** Loads KaTeX and its stylesheet once. A failed load leaves formulas as their TeX source. */
function loadKatex(): Promise<void> {
  return (loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([module]) => installKatex(module.default),
    () => {
      failed = true;
    },
  ));
}

// remark-math only reads TeX after `$` or a backslash, or inside a `math` fence.
const MAY_CONTAIN_MATH = /[$\\]|math/;

/**
 * Whether compiling `text` with math needs KaTeX that is not installed yet. When it does and
 * loading can still succeed, `pending` is the load to suspend on.
 */
export function katexRequirement(text: string): {
  readonly missing: boolean;
  readonly pending: Promise<void> | null;
} {
  if (isKatexInstalled() || !MAY_CONTAIN_MATH.test(text)) return { missing: false, pending: null };
  return { missing: true, pending: failed ? null : loadKatex() };
}
