import { THEME_COLOR_ROLES } from "./themePalettes.ts";

const FETCHES_BY_STRING = /image-set\(|\bsrc\(/i;
// Only CSS whitespace may come first. \s also matches U+00A0, which makes the address relative.
const URL_NOT_LOCAL = /url\((?![ \t\n\f\r]*["']?(?:data:|#))/i;
// Read tokens left to right, as CSS does: a url( or /* inside a string loads nothing, and a quote
// in an unquoted url( or after a backslash is not a string. A quoted url() that is not data: or #id
// keeps `url(` for the check.
const ESCAPE = String.raw`\\(?:(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{1,5}(?![0-9a-fA-F]))(?:\r\n|[\n\r\f])?|\r\n|[^0-9a-fA-F])`;
const STRING = String.raw`"(?:${ESCAPE}|[^"\\\n\r\f])*"|'(?:${ESCAPE}|[^'\\\n\r\f])*'`;
const URL_OR_STRING = String.raw`url\((?![ \t\n\f\r]*["'])([^)]*)|url\([ \t\n\f\r]*(${STRING})|${STRING}|${ESCAPE}`;
const CSS_TOKENS = new RegExp(String.raw`\/\*[\s\S]*?\*\/|${URL_OR_STRING}`, "gi");

/**
 * The code with its strings and comments removed, keeping `url(` where a quoted url() can load a
 * file. A declaration value keeps a comment or quoted url() that holds an escape. In a stylesheet
 * an unquoted url() is judged by its address too.
 */
function withoutStrings(code: string, stylesheet: boolean): string {
  return code.replace(CSS_TOKENS, (token, address?: string, urlString?: string) => {
    const url = stylesheet ? (address ?? urlString) : urlString;
    if (url !== undefined) {
      if (!stylesheet && url.includes("\\")) return token;
      return /^[ \t\n\f\r]*["']?(?:data:|#)/i.test(url) ? "" : "url(";
    }
    if (token.startsWith("/*")) {
      if (stylesheet) return "";
      return token.includes("\\") ? token : " ";
    }
    return /^["']/.test(token) ? "" : token;
  });
}

function fetchesOutsideStrings(code: string): boolean {
  return FETCHES_BY_STRING.test(code) || URL_NOT_LOCAL.test(code);
}

/**
 * Whether one declaration value can load a remote file. Clients drop those declarations.
 * Values with var() can keep escapes that spell `var` or `url`. Refuse escapes that survive
 * removing plain strings, including escapes in URL addresses.
 */
export function themeCssValueFetches(value: string): boolean {
  const code = withoutStrings(value, false);
  return code.includes("\\") || fetchesOutsideStrings(code);
}

/** A text check for early feedback. CSS escapes can dodge it; the client check is the guard. */
export function themeCssLoadsRemoteFiles(css: string): boolean {
  const code = withoutStrings(css, true);
  return /@import/i.test(code) || fetchesOutsideStrings(code);
}

/**
 * Selectors that theme CSS may rely on. Other class names may change between releases.
 * themeCssHooks.test.ts in apps/web fails when one of these leaves the source.
 */
export const THEME_CSS_HOOKS = [
  { selector: "[data-exodus-shell]", styles: "Exodus shell" },
  { selector: "[data-ex-shell-topbar]", styles: "shell top bar" },
  { selector: "[data-ex-nav-rail]", styles: "Space navigation rail" },
  { selector: '[data-relation="contacts-rail"]', styles: "contacts navigation" },
  { selector: '[data-relation="contact-row"]', styles: "Bot or Room contact row" },
  { selector: '[data-slot="contact-portrait"]', styles: "Bot portrait in the contacts rail" },
  { selector: '[data-slot="conversation-header"]', styles: "conversation header" },
  { selector: '[data-slot="conversation-timeline"]', styles: "conversation timeline surface" },
  { selector: '[data-slot="conversation-timeline-list"]', styles: "timeline scroller" },
  { selector: '[data-slot="conversation-timeline-row"]', styles: "timeline row" },
  {
    selector: '[data-slot="conversation-timeline-message"]',
    styles:
      'message card. Add [data-author="user"] or [data-author="assistant"] to target those messages.',
  },
  { selector: ".chat-markdown", styles: "message text" },
  { selector: ".chat-markdown-codeblock", styles: "code block" },
  { selector: '[data-slot="composer-shell"]', styles: "composer layout" },
  { selector: '[data-slot="composer-host"]', styles: "composer card with a context row" },
  { selector: '[data-slot="composer-main"]', styles: "composer input and controls" },
  { selector: '[data-slot="composer-input"]', styles: "composer text" },
  { selector: '[data-slot="connected-right-panel"]', styles: "right panel" },
  { selector: '[data-slot="terminal-resource-view"]', styles: "terminal resource surface" },
  { selector: '[data-slot="settings-surface"]', styles: "settings overlay" },
  { selector: '[data-slot="button"]', styles: "button" },
  { selector: '[data-slot="input"]', styles: "text input" },
  { selector: '[data-slot="switch"]', styles: "switch" },
  { selector: '[data-slot="select-trigger"]', styles: "select" },
  { selector: '[data-slot="dialog-popup"]', styles: "dialog" },
  { selector: '[data-slot="popover-popup"]', styles: "popover" },
  { selector: '[data-slot="menu-popup"]', styles: "menu" },
  { selector: '[data-slot="tooltip-popup"]', styles: "tooltip" },
  { selector: '[data-slot="scroll-area-scrollbar"]', styles: "overlay scrollbar" },
  { selector: '[data-slot="scroll-area-thumb"]', styles: "overlay scrollbar thumb" },
] as const;

/** What an agent needs to restyle the app. `exodus_theme_read` returns it. */
export const THEME_GUIDE = [
  "Themes restyle Exodus on web and desktop. Mobile does not use them.",
  "",
  "Colors: `canvas` and `accent` (hex) derive a full palette. `colors` overrides single roles, and `variants.light` or `variants.dark` does that for the other appearance. Prefer colors over CSS.",
  `Roles: ${THEME_COLOR_ROLES.join(", ")}.`,
  "",
  "CSS: `css` applies after the app's styles. Use `.dark` or `:root:not(.dark)` for one appearance.",
  "It cannot load files: no @import, no image-set(), and url() only with data: or #id.",
  'For a background image, copy a JPEG, PNG, or WebP file of up to 16 MB to `<themesDir>/<themeId>.jpg` (or .png, .webp), beside the theme file. CSS shows it with `var(--theme-background-image)`, such as `[data-slot="conversation-timeline"] { background: var(--theme-background-image) center / cover no-repeat; }`. Delete the file to remove it. The `css` field holds up to 100,000 characters, so use the separate file for images.',
  "The app's own rules can be more specific. If a rule has no effect, add !important.",
  "It cannot reach the terminal text, the file tree, or diff internals. Use color roles for those.",
  "Native scrollbars take `::-webkit-scrollbar` and `::-webkit-scrollbar-thumb`.",
  "",
  "Stable selectors (other class names change between releases, so do not use them):",
  ...THEME_CSS_HOOKS.map((hook) => `- ${hook.selector}: ${hook.styles}`),
  "",
  "You cannot see the result. Make small changes, then ask the user how it looks.",
  "To restore the built-in Exodus look, set `themeId` to `ember`. Set `appearance` to `dark` for the built-in dark look, or choose `light` or `system`. An empty `current` means no environment theme is selected.",
].join("\n");
