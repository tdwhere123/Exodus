import {
  BindingId,
  ConversationId,
  EnvironmentId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import { useContactChatSearch } from "~/domains/relations/contacts/useContactChatSearch";

import { act, render } from "../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const search = vi.hoisted(() => vi.fn());
vi.mock("~/rpc/atomHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => search,
}));

const conversations = Array.from({ length: 13 }, (_, index) =>
  ConversationId.make(`conversation-${index + 1}`),
);
const active = conversations[12]!;

function hit(conversationId: ConversationId, snippet = "only in the open conversation") {
  return {
    _tag: "Success" as const,
    value: {
      totalHits: 1,
      hasMore: false,
      hits: [
        {
          conversationId,
          bindingId: BindingId.make("binding-active"),
          threadId: ThreadId.make("thread-active"),
          turnItemId: TurnItemId.make("turn-active"),
          snippet,
        },
      ],
    },
  };
}

function SearchProbe({
  query,
  ids = conversations,
}: {
  readonly query: string;
  readonly ids?: readonly ConversationId[];
}) {
  const result = useContactChatSearch({
    environmentId: EnvironmentId.make("env-1"),
    query,
    conversationIds: ids,
    activeConversationId: active,
    titles: new Map([[active, "Open conversation"]]),
  });
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <ContactsRail
        bots={[]}
        rooms={[]}
        mainBotId={null}
        searchQuery={query}
        chatHits={result.hits}
        chatSearchStatus={result.status}
        onSelectBot={() => undefined}
        onSelectRoom={() => undefined}
      />
    </GTProvider>
  );
}

it("shows a match that exists only in the active conversation beyond the first twelve", async () => {
  search.mockImplementation(async (request: { input: { conversationId: ConversationId } }) =>
    request.input.conversationId === active
      ? hit(active)
      : { _tag: "Success", value: { hits: [] } },
  );
  await using screen = await render(<SearchProbe query="rollout" />);
  await expect.element(screen.getByRole("button", { name: /Open conversation/ })).toBeVisible();
  expect(screen.container.querySelector("[data-relation='contact-name']")?.textContent).toBe(
    "Open conversation",
  );
  expect(screen.container.querySelector("[data-chat-scope='current']")).not.toBeNull();
  const called = search.mock.calls.map(
    (call) => (call[0] as { input: { conversationId: ConversationId } }).input.conversationId,
  );
  expect(called).toContain(active);
});

it("searches the open and all other conversations for a one-character query", async () => {
  search.mockReset();
  search.mockImplementation(async ({ input }: { input: { conversationId: ConversationId } }) =>
    input.conversationId === active ? hit(active) : { _tag: "Success", value: { hits: [] } },
  );
  await using screen = await render(<SearchProbe query="z" />);
  await expect
    .element(screen.getByRole("button", { name: /only in the open conversation/ }))
    .toBeVisible();
  const called = search.mock.calls.map(
    (call) => (call[0] as { input: { conversationId: ConversationId } }).input.conversationId,
  );
  await expect.poll(() => search.mock.calls.length).toBe(conversations.length);
  expect(called[0]).toBe(active);
  expect(new Set(search.mock.calls.map(([request]) => request.input.conversationId))).toEqual(
    new Set(conversations),
  );
});

it("shows that a conversation search is still running", async () => {
  search.mockReset();
  search.mockImplementation(() => new Promise(() => undefined));
  await using screen = await render(<SearchProbe query="rollout" />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("Searching conversations");
  expect(screen.container.textContent).not.toContain(
    "No matching neighbors, rooms, or conversations",
  );
  expect(screen.container.textContent).not.toContain("No matches in loaded messages");
});

it.each([false, true])(
  "keeps the search pending until the delayed conversation answers (has early hit: %s)",
  async (hasEarlyHit) => {
    search.mockReset();
    const other = conversations[0]!;
    const early = Promise.withResolvers<ReturnType<typeof hit>>();
    const late = Promise.withResolvers<ReturnType<typeof hit>>();
    search.mockImplementation(({ input }: { input: { conversationId: ConversationId } }) =>
      input.conversationId === active ? early.promise : late.promise,
    );
    await using screen = await render(<SearchProbe query="rollout" ids={[active, other]} />);
    await expect.poll(() => search.mock.calls.length).toBe(2);
    const earlyResponse = hit(active, "Early matching message");
    await act(async () => {
      early.resolve(
        hasEarlyHit
          ? earlyResponse
          : { ...earlyResponse, value: { ...earlyResponse.value, hits: [], totalHits: 0 } },
      );
    });
    await expect.element(screen.getByRole("status")).toHaveTextContent("Searching conversations");
    expect(screen.container.textContent).not.toContain(
      "No matching neighbors, rooms, or conversations",
    );
    if (hasEarlyHit) {
      await expect
        .element(screen.getByRole("button", { name: /Early matching message/ }))
        .toBeVisible();
    }

    await act(async () => late.resolve(hit(other, "Delayed matching message")));
    await expect
      .element(screen.getByRole("button", { name: /Delayed matching message/ }))
      .toBeVisible();
    await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  },
);

it.each([
  { limit: "server page", ids: [active], count: 3, hasMore: true },
  {
    limit: "sidebar display",
    ids: [active, ...conversations.slice(0, 8)],
    count: 8,
    hasMore: false,
  },
])("explains completed but bounded search results ($limit)", async ({ ids, count, hasMore }) => {
  search.mockReset();
  search.mockImplementation(async ({ input }: { input: { conversationId: ConversationId } }) => {
    const response = hit(input.conversationId);
    return hasMore
      ? {
          ...response,
          value: {
            totalHits: 4,
            hasMore: true,
            hits: Array.from({ length: 3 }, (_, index) => ({
              ...response.value.hits[0]!,
              turnItemId: TurnItemId.make("turn-page-" + index),
            })),
          },
        }
      : response;
  });
  await using screen = await render(<SearchProbe query="rollout" ids={ids} />);
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Showing only some chat matches. Try a more specific search.");
  expect(search).toHaveBeenCalledTimes(ids.length);
  expect(screen.container.querySelectorAll("[data-chat-hit]")).toHaveLength(count);
  expect(screen.container.textContent).not.toContain(
    "No matching neighbors, rooms, or conversations",
  );
});

it("shows the final empty state after searching beyond twelve conversations", async () => {
  search.mockReset();
  search.mockImplementation(async () => ({ _tag: "Success", value: { hits: [] } }));
  const ids = [...conversations, ConversationId.make("conversation-14")];
  function LimitedProbe() {
    const result = useContactChatSearch({
      environmentId: EnvironmentId.make("env-1"),
      query: "rollout",
      conversationIds: ids,
      activeConversationId: ids[13]!,
      titles: new Map(ids.map((id, index) => [id, `Conversation ${index + 1}`])),
    });
    return (
      <GTProvider locale="en" translations={{ en: {} }}>
        <ContactsRail
          bots={[]}
          rooms={[]}
          mainBotId={null}
          searchQuery="rollout"
          chatHits={result.hits}
          chatSearchStatus={result.status}
          onSelectBot={() => undefined}
          onSelectRoom={() => undefined}
        />
      </GTProvider>
    );
  }
  await using screen = await render(<LimitedProbe />);
  await expect
    .poll(() => screen.container.textContent)
    .toContain("No matching neighbors, rooms, or conversations");
  expect(search.mock.calls).toHaveLength(ids.length);
  expect(screen.container.textContent).not.toContain(
    "Showing only some chat matches. Try a more specific search.",
  );
  expect(screen.container.textContent).not.toContain("No matches in loaded messages");
});

it("keeps the hit list when the open conversation changes", async () => {
  search.mockReset();
  const signals: AbortSignal[] = [];
  search.mockImplementation(
    async (
      request: { input: { conversationId: ConversationId } },
      call?: { signal?: AbortSignal },
    ) => {
      if (call?.signal) signals.push(call.signal);
      return request.input.conversationId === conversations[0]
        ? hit(conversations[0]!)
        : { _tag: "Success", value: { hits: [] } };
    },
  );
  function SwitchingSearch({ active }: { readonly active: ConversationId }) {
    const result = useContactChatSearch({
      environmentId: EnvironmentId.make("env-1"),
      query: "走查",
      conversationIds: conversations,
      activeConversationId: active,
      titles: new Map([[conversations[0]!, "Grok"]]),
    });
    return (
      <GTProvider locale="en" translations={{ en: {} }}>
        <ContactsRail
          bots={[]}
          rooms={[]}
          mainBotId={null}
          searchQuery="走查"
          chatHits={result.hits}
          chatSearchStatus={result.status}
          onSelectBot={() => undefined}
          onSelectRoom={() => undefined}
        />
      </GTProvider>
    );
  }
  await using screen = await render(<SwitchingSearch active={conversations[0]!} />);
  await expect.element(screen.getByRole("button", { name: /Grok/ })).toBeVisible();
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  const calls = search.mock.calls.length;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await screen.rerender(<SwitchingSearch active={conversations[1]!} />);
    await expect.element(screen.getByRole("button", { name: /Grok/ })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Searching conversations");
    await vi.advanceTimersByTimeAsync(250);
    expect(search.mock.calls.length).toBe(calls);
    expect(signals.some((signal) => signal.aborted)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("shows a search failure instead of an empty result", async () => {
  search.mockReset();
  search.mockImplementation(async () => ({ _tag: "Failure" }));
  await using screen = await render(<SearchProbe query="rollout" />);
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Search failed");
  expect(screen.container.textContent).not.toContain(
    "No matching neighbors, rooms, or conversations",
  );
});
