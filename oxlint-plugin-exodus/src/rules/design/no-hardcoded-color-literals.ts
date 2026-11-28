import { defineRule, type ESTree } from "@oxlint/plugins";

const colorFunction =
  /(?<![\w-])(?:rgba?|hsla?|oklch|oklab)\(\s*(?=[+-]?(?:\d|\.\d)|none\b|from\b|(?:var|calc)\(|\$\{)/iu;
const hexColor = /(?<![\w/#-])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])/giu;
const issuePrefix =
  /\b(?:issues?|prs?|pull requests?|fix(?:es)?|clos(?:e|es)|resolv(?:e|es))\s+$/iu;

function containsColor(value: string) {
  const text = value.replace(/\burl\([^)]*\)|(?<=\]\()#[^)]*/giu, "");
  if (colorFunction.test(text)) return true;
  for (const match of text.matchAll(hexColor)) {
    if (/^#\d+$/u.test(match[0]) && issuePrefix.test(text.slice(0, match.index))) continue;
    return true;
  }
  return false;
}

function isLinkFragment(node: ESTree.Node, value: string) {
  if (!/^#[\w.-]+$/u.test(value)) return false;
  const parent = node.parent?.type === "JSXExpressionContainer" ? node.parent.parent : node.parent;
  return (
    parent?.type === "JSXAttribute" &&
    parent.name.type === "JSXIdentifier" &&
    ["href", "xlinkHref", "src", "to"].includes(parent.name.name)
  );
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Use semantic design tokens for colors in the web foundations." },
  },
  create(context) {
    const check = (node: ESTree.Node, text: string) => {
      if (!isLinkFragment(node, text) && containsColor(text)) {
        context.report({ node, message: "Use a semantic --ex-* token for this color." });
      }
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateLiteral(node) {
        check(node, node.quasis.map(({ value }) => value.cooked ?? value.raw).join("${}"));
      },
    };
  },
});
