import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { StorageBreakdown } from "~/domains/settings/sections/storage/StorageBreakdown";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(bytes: number | null, partial = false) {
  const usage = bytes === null ? null : { bytes, eligible: bytes };
  const empty = bytes === null ? null : { bytes: 0, eligible: 0 };
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <StorageBreakdown
        database="12 MB"
        data={{
          schedule: null,
          history: [],
          canRestore: false,
          lastRestore: null,
          cache: usage,
          logs: partial ? null : empty,
          documents: bytes === null ? null : { bytes: bytes * 3, eligible: 0 },
          workflows: empty,
          persona: empty,
          attachments: empty,
        }}
      />
    </GTProvider>,
  );
}

it("counts measured directories once, excluding reclaimable subsets and database labels", () => {
  const html = render(1024, true);
  for (const text of [
    "4.00 KB",
    "75%",
    "25%",
    "12 MB",
    "Measured files only",
    "conic-gradient",
    "—",
  ])
    expect(html).toContain(text);
});

it("distinguishes measured empty storage from unavailable measurements without drawing shares", () => {
  const empty = render(0);
  expect(empty).toContain("0 B");
  expect(empty).not.toContain("conic-gradient");
  const unknown = render(null);
  expect(unknown).toContain("Unavailable");
  expect(unknown).not.toContain("0 B");
  expect(unknown).not.toContain("conic-gradient");
});
