import {
  buildDocumentPackage,
  documentCapabilities,
  type DocumentPackage,
} from "@exodus/observation-core/documentPackage";

// This reference builds against the public SDK alone. Preserve prior bytes for rollback.
export const referenceId = "exodus.markdown";

const original = {
  manifest: {
    apiVersion: 1,
    id: referenceId,
    version: "1.0.0",
    provides: { name: "document.extract", major: 1 },
    input: "document",
  },
  title: "Markdown selection",
  author: "Exodus",
  navigation: true,
  permissions: ["selection"],
  program: { apiVersion: 1, steps: [{ op: "stripMarkdownHeadings" }] },
  tests: [{ input: "## Heading\nText", expected: "Heading\nText" }],
} as const satisfies DocumentPackage;

const current = {
  ...original,
  manifest: { ...original.manifest, version: "1.1.0" },
  program: {
    apiVersion: 1,
    steps: [...original.program.steps, { op: "replace", find: "**", with: "" }],
  },
  tests: [...original.tests, { input: "# **标题**", expected: "标题" }],
} as const satisfies DocumentPackage;

const interactive = {
  ...current,
  manifest: { ...current.manifest, version: "1.2.0" },
  permissions: ["selection", "manualInput", "observationSummary"],
} as const satisfies DocumentPackage;

const preview = {
  ...interactive,
  manifest: { ...interactive.manifest, version: "1.3.0" },
  view: "lines",
  component: "text",
} as const satisfies DocumentPackage;

export const referencePackages = [preview, interactive, current, original].map((pkg) => ({
  ...documentCapabilities(pkg),
  json: buildDocumentPackage(pkg),
  title: pkg.title,
  author: pkg.author,
  navigation: pkg.navigation,
  version: pkg.manifest.version,
}));
