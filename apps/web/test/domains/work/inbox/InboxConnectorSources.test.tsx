import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import {
  InboxNotificationArchiveArea,
  type ObservedNotification,
} from "~/domains/work/inbox/InboxNotificationArchiveArea";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function renderNotices(sources: readonly ObservedNotification["source"][]) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <InboxNotificationArchiveArea
        environmentId={null}
        generation={1}
        notifications={sources.map((source, index) => ({
          source,
          activity: {
            id: "internal-delivery:" + index,
            summary: "https://private.example/stream?access_token=do-not-render",
            sourceLabel: "account@example.test",
            timestampLabel: "10:30",
          },
        }))}
        save={vi.fn(async () => "ok" as const)}
        onOpen={vi.fn(async () => true)}
      />
    </GTProvider>,
  );
}

it("renders only subscribed cards and keeps account keys and raw titles out of visible and accessible text", () => {
  const imap = { kind: "imap", scope: "secret-one" } as const;
  const html = renderNotices([
    { kind: "gmail", scope: "secret-one" },
    { kind: "gmail", scope: "secret-two" },
    imap,
    imap,
    { kind: "imap", scope: "secret-two" },
    { kind: "calendar", scope: "secret-three", calendarAccess: "google" },
    { kind: "calendar", scope: "secret-four", calendarAccess: "ics" },
    { kind: "calendar", scope: "secret-five", calendarAccess: "caldav" },
    { kind: "rss", scope: "secret-six", label: "news.example.test" },
    { kind: "issue", scope: "secret-seven" },
    { kind: "pull-request", scope: "secret-eight" },
  ]);
  expect(html.match(/data-inbox-deck-group=/g)).toHaveLength(10);
  expect(html.match(/data-inbox-group-toggle=/g)).toHaveLength(1);
  for (const kind of ["gmail", "imap", "calendar", "rss", "issue", "pull-request"]) {
    expect(html).toContain(`data-inbox-category="${kind}"`);
    expect(html).toContain(`data-source-kind="${kind}"`);
  }
  for (const label of [
    "Gmail account 1",
    "Gmail account 2",
    "IMAP · 1",
    "IMAP · 2",
    "Google Calendar",
    "ICS",
    "CalDAV",
    "news.example.test",
    "Issue update",
    "Pull request update",
  ]) {
    expect(html).toContain(label);
  }
  expect(html).toContain("Read-only here.");
  expect(html).toContain("Mail content is not shown");
  expect(html).not.toMatch(
    /secret-|access_token|do-not-render|internal-delivery|account@example|Go to source|data-archive-notification|data-writable|data-host-platform/,
  );
});

it("explains that signing in alone is not a subscription without synthesizing cards", () => {
  const html = renderNotices([]);
  expect(html).toContain("Add a subscription in Environment monitoring");
  expect(html).not.toContain("data-inbox-notice");
});
