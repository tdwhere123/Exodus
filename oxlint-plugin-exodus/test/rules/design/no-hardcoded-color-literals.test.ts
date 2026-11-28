import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../../ruleTestHarness.ts";

const rule = createOxlintRuleHarness("exodus/no-hardcoded-color-literals", {
  filename: "fixture.tsx",
});

describe("exodus/no-hardcoded-color-literals", () => {
  rule.valid(
    "accepts semantic values and Tailwind token references",
    `const el = <div className="bg-(--ex-surface)" style={{ color: "var(--ex-text)" }} />;`,
  );
  rule.valid(
    "accepts anchors, fragment URLs, issue references, and regex literals",
    [
      'const el = <a href="#abc" aria-label="Issue #123 is closed">Details</a>;',
      'const links = ["#section", "/docs#beef", "https://example.com/#deadbeef", "[Read](#abc)", "url(#abc)"];',
      "const pattern = /#abcd|rgb\\(/;",
    ].join("\n"),
  );
  rule.invalid("rejects three-digit hex in JSX", 'const el = <span color="#abc" />;');
  rule.invalid("rejects four-digit hex in style objects", 'const style = { color: "#abcd" };');
  rule.invalid("rejects six-digit hex within CSS", 'const border = "1px solid #123456";');
  rule.invalid("rejects eight-digit Tailwind hex", 'const classes = "md:bg-[#123456ab]/90";');
  rule.invalid("rejects RGB in Tailwind", 'const classes = "text-[rgb(10_20_30)]";');
  rule.invalid("rejects RGBA", 'const color = "rgba(10, 20, 30, .5)";');
  rule.invalid(
    "rejects HSL in gradients",
    'const bg = "linear-gradient(hsl(30 50% 50%), transparent)";',
  );
  rule.invalid("rejects HSLA", 'const color = "hsla(30, 50%, 50%, 0.5)";');
  rule.invalid("rejects OKLCH", 'const classes = "border-[oklch(0.8_0.1_210)]";');
  rule.invalid("rejects OKLab with CSS math", 'const color = "oklab(calc(.5 + .1) 0 0)";');
  rule.invalid(
    "rejects hardcoded colors in an interpolated template",
    "const style = `border: ${width}px solid #ccc; color: rgb(${channels})`;",
  );
});
