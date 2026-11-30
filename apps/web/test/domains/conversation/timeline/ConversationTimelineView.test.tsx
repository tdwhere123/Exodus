import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it, vi } from "vite-plus/test";

import { ConversationTimelineContent } from "~/domains/conversation/timeline/ConversationTimelineView";
import { conversationId } from "./timeline.test-fixtures";

vi.mock("~/domains/conversation/timeline/timelineQueries", () => ({ useTimelineQueries: vi.fn() }));
vi.mock("~/state/environments", () => ({ usePrimaryEnvironmentId: vi.fn() }));
vi.mock("~/state/exodus", () => ({}));
vi.mock("~/state/entities", () => ({}));
vi.mock("~/state/threads", () => ({}));
vi.mock("~/domains/conversation/markdown/blocks/ChatMarkdown", () => ({ default: vi.fn() }));

beforeAll(async () => {
  await initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
});

function markup(source: ComponentProps<typeof ConversationTimelineContent>["source"]) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConversationTimelineContent
        conversationId={conversationId}
        environmentId={null}
        visible
        source={source}
        readState={null}
        dispatch={vi.fn()}
        requestId={() => "request"}
        headerSlot={<header>Conversation header</header>}
        composerSlot={<footer>Composer slot</footer>}
      />
    </GTProvider>,
  );
}

it("renders loading, empty, and error states with the surrounding slots", () => {
  const loading = markup({ kind: "loading" });
  expect(loading).toContain('data-timeline-state="loading"');
  expect(loading).toContain("Loading conversation");
  expect(loading).toContain("Conversation header");
  expect(loading).toContain("Composer slot");
  const empty = markup({ kind: "room", messages: [] });
  expect(empty).toContain('data-timeline-state="empty"');
  expect(empty).toContain("No messages yet.");
  const error = markup({ kind: "error" });
  expect(error).toContain('data-timeline-state="error"');
  expect(error).toContain("Could not load the conversation.");
});
