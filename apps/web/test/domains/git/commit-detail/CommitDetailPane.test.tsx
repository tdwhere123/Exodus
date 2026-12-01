import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { CommitDetailPane } from "~/domains/git/commit-detail/CommitDetailPane";

vi.mock("~/domains/git/diff-surface/StyledDiffCodeView", () => ({
  StyledDiffCodeView: () => null,
}));

initializeGT({ defaultLocale: "en", locales: ["en", "zh"], loadTranslations: async () => ({}) });

const timestamp = "2026-11-28T09:32:00.000Z";
const detail = {
  commit: {
    hash: "123456789",
    shortHash: "1234567",
    subject: "Sort contacts",
    parents: [],
    authorName: "Lin",
    timestamp,
  },
  files: [],
};

describe("commit detail timestamp", () => {
  it.each(["en", "zh"])("uses the active %s UI locale", (locale) => {
    const html = renderToStaticMarkup(
      <GTProvider locale={locale} translations={{ en: {}, zh: {} }}>
        <CommitDetailPane detail={detail} onClose={() => {}} />
      </GTProvider>,
    );
    const expected = new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(timestamp));
    expect(html).toContain(`>${expected}</time>`);
  });
});
