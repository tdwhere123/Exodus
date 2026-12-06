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

import { render } from "../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const search = vi.hoisted(() => vi.fn());
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => search,
}));

const conversations = Array.from({ length: 13 }, (_, index) =>
  ConversationId.make(`conversation-${index + 1}`),
);
const active = conversations[12]!;

function hit(conversationId: ConversationId) {
  return {
    _tag: "Success" as const,
    value: {
      hits: [
        {
          conversationId,
          bindingId: BindingId.make("binding-active"),
          threadId: ThreadId.make("thread-active"),
          turnItemId: TurnItemId.make("turn-active"),
          snippet: "only in the open conversation",
        },
      ],
    },
  };
}

function SearchProbe({ query }: { readonly query: string }) {
  const result = useContactChatSearch({
    environmentId: EnvironmentId.make("env-1"),
    query,
    conversationIds: conversations,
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
    "Other conversations were not fully searched.",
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
  expect(screen.container.textContent).not.toContain("Searching conversations");
  const calls = search.mock.calls.length;
  await screen.rerender(<SwitchingSearch active={conversations[1]!} />);
  await expect.element(screen.getByRole("button", { name: /Grok/ })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Searching conversations");
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(search.mock.calls.length).toBe(calls);
  expect(signals.some((signal) => signal.aborted)).toBe(false);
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
