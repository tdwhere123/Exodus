import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { InboxCard, type InboxCardProps } from "~/domains/work/inbox/InboxCard";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(props: Partial<InboxCardProps>) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <InboxCard activityEntries={[]} pendingItems={[]} runningTasks={[]} {...props} />
    </GTProvider>,
  );
}

it.each([
  ["approval", "Deny"],
  ["project-access", "Deny"],
  ["question", "Dismiss"],
] as const)("labels the %s action %s", (kind, action) => {
  const html = render({
    pendingItems: [
      {
        id: "1",
        kind,
        summary: "Review workspace scope",
        sourceLabel: "Lin",
        timestampLabel: "Now",
      },
    ],
    onDismissItem: () => {},
    onViewAllActivity: () => {},
  });

  expect(html).toContain(`>${action}</button>`);
  expect(html).not.toContain("View all activity");
});

it("marks an observation gap and offers the full activity view", () => {
  const html = render({
    activeTab: "activity",
    activityEntries: [
      {
        id: "1",
        summary: "Some repository events could not be collected.",
        sourceLabel: "Subscription",
        timestampLabel: "Now",
        tone: "gap",
      },
    ],
    onViewAllActivity: () => {},
  });

  expect(html).toContain("data-inbox-history-gap");
  expect(html).toContain("History gap");
  expect(html).toContain("Some repository events could not be collected.");
  expect(html).toContain("View all activity</button>");
});
