import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
import { useSyncExternalStore } from "react";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import {
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  ObservationEventId,
  ObservationSubscriptionId,
  PositiveInt,
  SourceId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { useExodusDomainProjection } from "~/environments/exodus";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { useEnvironmentScope } from "~/environments/access";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { observationFocusReceipts } from "~/environments/observationFocusReceipts";
import { createSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import {
  MatterTimeline,
  MatterMessage,
  OrganizeMessage,
} from "~/domains/work/matter/MatterTimeline";
import MatterResourceView from "~/domains/work/matter/MatterResourceView";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  conversationId,
  timelineItem,
  timelineWindow,
} from "../../conversation/timeline/timeline.test-fixtures";
import {
  useMatterChange,
  useMatterRead,
  type OpenMatter,
} from "~/domains/work/matter/matterQueries";
import { act, render } from "../../../render";
import "~/index.css";

vi.mock(import("~/environments/access"), { spy: true });
vi.mock(import("~/environments/exodus"), { spy: true });
vi.mock(import("~/environments/environments"), { spy: true });
vi.mock(import("~/domains/work/matter/matterQueries"));
const focus = vi.hoisted(() => ({ resolve: vi.fn(), session: {} }));
vi.mock("@exodus/client-runtime/transport/rpc", async (original) => {
  const actual = await original<typeof import("@exodus/client-runtime/transport/rpc")>();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const generation = Atom.make(7);
  const connection = Atom.make(
    AsyncResult.success([{ phase: "connected" }, Option.some(focus.session)] as const),
  );
  return {
    ...actual,
    environmentSessionGenerationAtom: () => generation,
    environmentConnectionAtom: () => connection,
  };
});
vi.mock("~/environments/primaryEnvironment", async (original) => {
  const actual = await original<typeof import("~/environments/primaryEnvironment")>();
  const { Atom } = await import("effect/reactivity");
  return { ...actual, primaryEnvironmentIdAtom: Atom.make("lake") };
});
vi.mock("~/rpc/atomHooks", async (original) => {
  const actual = await original<typeof import("~/rpc/atomHooks")>();
  return {
    ...actual,
    useAtomCommand: (command: { label: string }) =>
      command.label === "environment-data:exodus:resource-ref-open" ? focus.resolve : vi.fn(),
  };
});
vi.mock(import("~/domains/interaction/target/useInteractionTarget"), { spy: true });
const recentMessages = vi.fn();
vi.mock("~/domains/conversation/timeline/ConversationTimelineView", () => ({
  useTimelineQueries: () => ({ latest: recentMessages }),
}));

const environmentId = EnvironmentId.make("lake");
const source = { sourceId: SourceId.make("first"), revision: Revision.make(1) };
const matterId = "travel";
const latest: OpenMatter = {
  kind: "open",
  card: {
    matterId,
    title: "Lake walk",
    version: 2,
    status: "active",
    updatedAt: "2026-12-16",
    questions: [],
    outputs: [],
  },
  text: {
    title: "Lake walk",
    goal: "Walk together",
    decisions: "",
    progress: "",
    next: "Saturday",
    questions: [],
  },
  sources: [source],
  evidence: [],
  discussions: [],
  shares: [],
};

const botId = BotId.make("maple");
function readyProjection(): ReturnType<typeof useExodusDomainProjection> {
  return {
    status: "ready",
    error: null,
    state: {
      ...emptyDomainProjectionState,
      conversations: {
        [conversationId]: {
          conversationId,
          kind: "main",
          botId,
          version: EntityVersion.make(1),
          createdAt: "2026-12-16",
          updatedAt: "2026-12-16",
        },
      },
      bots: {
        [botId]: {
          botId,
          name: "Maple",
          avatar: null,
          identityColor: "default",
          defaultModel: null,
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: false,
          version: EntityVersion.make(1),
          createdAt: "2026-12-16",
          updatedAt: "2026-12-16",
        },
      },
    },
  };
}
function setup(readOnly = false, opened: OpenMatter | null = latest, empty = false) {
  focus.resolve.mockReset();
  vi.mocked(useActiveInteractionTarget).mockReturnValue(null);
  vi.mocked(useExodusDomainProjection).mockReturnValue(readyProjection());
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  vi.mocked(useEnvironmentScope).mockImplementation(
    (_env, scope) => !readOnly || scope === AuthOrchestrationReadScope,
  );
  const change = vi.fn<ReturnType<typeof useMatterChange>>().mockResolvedValue(null);
  vi.mocked(useMatterChange).mockReturnValue(change);
  vi.mocked(useMatterRead).mockImplementation((_id, input) => ({
    data:
      input?.action === "open"
        ? opened
        : input?.action === "list"
          ? { kind: "list", items: empty ? [] : [latest.card] }
          : input?.action === "receipts"
            ? {
                kind: "receipts",
                items: [
                  {
                    matterId,
                    source,
                    version: 1,
                    title: "Day trip",
                    goal: "Find a quiet spot",
                    next: "Check the weather",
                  },
                ],
              }
            : null,
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: input?.action === "open" && !opened,
    isSuccess: input?.action !== "open" || !!opened,
    refresh: vi.fn(),
  }));
  return change;
}
it("offers committed messages from the active Main in an empty matter list without a secondary pane", async () => {
  const change = setup(false, latest, true);
  vi.mocked(useActiveInteractionTarget).mockReturnValue({ conversationId });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  expect(store.getSnapshot().viewConversationId).toBeNull();
  recentMessages.mockResolvedValue(
    timelineWindow([
      { ...timelineItem("Lake walk", 1), sourceRef: source },
      { ...timelineItem("In progress", 2, undefined, { streaming: true }), sourceRef: source },
      timelineItem("No source", 3),
    ]),
  );
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <MatterResourceView resource={{ kind: "matter" }} container="resources" visible />
      </SpaceStoreContext>
    </GTProvider>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Choose a recent message" }).click();
  await expect.element(screen.getByRole("button", { name: "Lake walk" })).toBeVisible();
  expect(screen.container.textContent).not.toMatch(/In progress|No source/);
  await screen.getByRole("button", { name: "Lake walk" }).click();
  await expect
    .element(screen.getByRole("textbox", { name: "Matter title" }))
    .toHaveValue("Lake walk");
  expect(change).not.toHaveBeenCalled();
});
it("reviews only selected revisions and puts the card on the first selection after confirmation", async () => {
  const change = setup();
  change.mockResolvedValue({ matterId, version: 1 });
  vi.mocked(useActiveInteractionTarget).mockReturnValue({ conversationId });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const add = vi.spyOn(store, "addViewToResources");
  const plan = { sourceId: SourceId.make("plan"), revision: Revision.make(3) };
  const decision = { sourceId: SourceId.make("choice"), revision: Revision.make(2) };
  recentMessages.mockResolvedValue(
    timelineWindow([
      { ...timelineItem("Train or ferry", 1), sourceRef: plan },
      { ...timelineItem("Private chat", 2), sourceRef: source },
      {
        ...timelineItem("Take option two", 3, undefined, { type: "user_message" }),
        sourceRef: decision,
      },
      {
        ...timelineItem("Another conversation", 4),
        conversationId: ConversationId.make("other"),
        sourceRef: { ...source, sourceId: SourceId.make("other") },
      },
    ]),
  );
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <MatterResourceView resource={{ kind: "matter" }} container="resources" visible />
      </SpaceStoreContext>
    </GTProvider>,
    { router: false },
  );
  async function review() {
    await screen.getByRole("button", { name: "Choose a recent message" }).click();
    await screen.getByRole("button", { name: "Select multiple" }).click();
    expect(screen.container.textContent).not.toContain("Another conversation");
    await screen.getByRole("button", { name: /Train or ferry/ }).click();
    const preview = screen.getByRole("button", { name: "Review new matter" });
    await expect.element(preview).toBeDisabled();
    await screen.getByRole("button", { name: /Private chat/ }).click();
    await screen.getByRole("button", { name: /Private chat/ }).click();
    await screen.getByRole("button", { name: /Take option two/ }).click();
    await preview.click();
    const messages = screen.getByRole("listitem");
    await expect
      .poll(() => messages.elements().map((item) => item.textContent))
      .toEqual(["Matter card hereTrain or ferry", "Take option two"]);
    expect(screen.container.textContent).not.toMatch(/Private chat|Add to an existing matter/);
  }
  await review();
  const title = screen.getByRole("textbox", { name: "Matter title" });
  await title.fill("Discard this");
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(change).not.toHaveBeenCalled();
  expect(add).not.toHaveBeenCalled();
  await review();
  await expect.element(title).toHaveValue("");
  await expect.element(screen.getByRole("textbox", { name: "Goal" })).toHaveValue("");
  await title.fill("Lake crossing");
  await screen.getByRole("textbox", { name: "Goal" }).fill("Reach the island");
  await screen.getByRole("textbox", { name: "Decisions" }).fill("Ferry before noon");
  await screen.getByRole("textbox", { name: "Next step" }).fill("Book tickets");
  expect(change).not.toHaveBeenCalled();
  expect(add).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Create matter" }).click();
  expect(change).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      action: "organize",
      draft: {
        sources: [plan, decision],
        documentIds: [],
        text: {
          title: "Lake crossing",
          goal: "Reach the island",
          decisions: "Ferry before noon",
          next: "Book tickets",
          progress: "",
          questions: [],
        },
      },
    }),
  );
  expect(add).toHaveBeenCalledExactlyOnceWith({ kind: "matter", matterId });
});
it("keeps a retryable preview but discards the entire selection on source invalidation", async () => {
  const change = setup();
  vi.mocked(useMatterChange).mockImplementation((_id, onFailure) => async (input) => {
    const result = await change(input);
    if (!result) onFailure?.(change.mock.calls.length === 1 ? "unknown" : "target_invalidated");
    return result;
  });
  vi.mocked(useActiveInteractionTarget).mockReturnValue({ conversationId });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const add = vi.spyOn(store, "addViewToResources");
  const reply = { sourceId: SourceId.make("reply"), revision: Revision.make(1) };
  const revised = { ...source, revision: Revision.make(2) };
  const refresh = Promise.withResolvers<ReturnType<typeof timelineWindow>>();
  recentMessages
    .mockReset()
    .mockResolvedValueOnce(
      timelineWindow([
        { ...timelineItem("Old options", 1), sourceRef: source },
        { ...timelineItem("Second option", 2), sourceRef: reply },
      ]),
    )
    .mockReturnValueOnce(refresh.promise);
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <MatterResourceView resource={{ kind: "matter" }} container="resources" visible />
      </SpaceStoreContext>
    </GTProvider>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Choose a recent message" }).click();
  const multiple = screen.getByRole("button", { name: "Select multiple" });
  await multiple.click();
  await screen.getByRole("button", { name: /Old options/ }).click();
  await screen.getByRole("button", { name: /Second option/ }).click();
  const review = screen.getByRole("button", { name: "Review new matter" });
  await review.click();
  const title = screen.getByRole("textbox", { name: "Matter title" });
  await title.fill("Trip");
  const create = screen.getByRole("button", { name: "Create matter" });
  await create.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(title).toHaveValue("Trip");
  expect(recentMessages).toHaveBeenCalledTimes(1);
  await create.click();
  await expect.element(create).not.toBeInTheDocument();
  expect(change.mock.calls[1]).toEqual(change.mock.calls[0]);
  expect(recentMessages).toHaveBeenCalledTimes(2);
  expect(screen.container.textContent).not.toMatch(/Old options|Second option/);
  expect(add).not.toHaveBeenCalled();
  refresh.resolve(
    timelineWindow([
      { ...timelineItem("Updated options", 1), sourceRef: revised },
      { ...timelineItem("Second option", 2), sourceRef: reply },
    ]),
  );
  await multiple.click();
  await screen.getByRole("button", { name: /Updated options/ }).click();
  await expect.element(review).toBeDisabled();
  await screen.getByRole("button", { name: /Second option/ }).click();
  await review.click();
  await expect.element(title).toHaveValue("");
  expect(change).toHaveBeenCalledTimes(2);
  change.mockResolvedValue({ matterId, version: 1 });
  await title.fill("Updated trip");
  await create.click();
  expect(change.mock.calls[2]?.[0]).toMatchObject({
    action: "organize",
    draft: { sources: [revised, reply] },
  });
  expect(change.mock.calls[2]?.[0].requestId).not.toBe(change.mock.calls[0]?.[0].requestId);
  expect(add).toHaveBeenCalledExactlyOnceWith({ kind: "matter", matterId });
});

it("preserves the selection and unknown write across sync but forgets them on confirmed loss", async () => {
  const change = setup();
  vi.mocked(useActiveInteractionTarget).mockReturnValue({ conversationId });
  const ready = readyProjection();
  const projection = Atom.make<ReturnType<typeof useExodusDomainProjection>>(ready);
  const registry = AtomRegistry.make();
  vi.mocked(useExodusDomainProjection).mockImplementation(function useTestProjection() {
    return useAtomValue(projection);
  });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const reply = { sourceId: SourceId.make("reply"), revision: Revision.make(2) };
  recentMessages.mockReset().mockResolvedValue(
    timelineWindow([
      { ...timelineItem("Route options", 1), sourceRef: source },
      { ...timelineItem("Choose ferry", 2), sourceRef: reply },
    ]),
  );
  const interrupt = () =>
    act(() =>
      registry.set(projection, {
        status: "syncing",
        state: emptyDomainProjectionState,
        error: null,
      }),
    );
  const resume = () => act(() => registry.set(projection, ready));
  try {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <RegistryContext value={registry}>
          <SpaceStoreContext value={store}>
            <MatterResourceView resource={{ kind: "matter" }} container="resources" visible />
          </SpaceStoreContext>
        </RegistryContext>
      </GTProvider>,
      { router: false },
    );
    const choose = screen.getByRole("button", { name: "Choose a recent message" });
    await choose.click();
    await screen.getByRole("button", { name: "Select multiple" }).click();
    const first = screen.getByRole("button", { name: /Route options/ });
    await first.click();
    const selectedMessage = first.element();
    await interrupt();
    await expect.poll(() => selectedMessage.closest("[hidden][inert]")).not.toBeNull();
    await resume();
    await expect.element(first).toHaveAttribute("aria-pressed", "true");
    await screen.getByRole("button", { name: /Choose ferry/ }).click();
    await screen.getByRole("button", { name: "Review new matter" }).click();
    const title = screen.getByRole("textbox", { name: "Matter title" });
    const decisions = screen.getByRole("textbox", { name: "Decisions" });
    await title.fill("Crossing");
    await decisions.fill("No cars");
    const create = screen.getByRole("button", { name: "Create matter" });
    await create.click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    const submitButton = create.element();
    await interrupt();
    await expect.poll(() => submitButton.closest("[hidden][inert]")).not.toBeNull();
    await expect.element(screen.getByText("Choose ferry")).not.toBeVisible();
    await resume();
    await expect.element(title).toHaveValue("Crossing");
    await expect.element(decisions).toHaveValue("No cars");
    expect(change).toHaveBeenCalledTimes(1);
    expect(change.mock.calls[0]?.[0]).toMatchObject({
      action: "organize",
      requestId: expect.any(String),
      draft: { sources: [source, reply] },
    });
    await create.click();
    expect(change).toHaveBeenCalledTimes(2);
    expect(change.mock.calls[1]).toEqual(change.mock.calls[0]);
    expect(recentMessages).toHaveBeenCalledTimes(1);
    await act(() => registry.set(projection, { ...ready, state: emptyDomainProjectionState }));
    await expect.element(title).not.toBeInTheDocument();
    await resume();
    await expect.element(choose).toBeVisible();
    expect(screen.container.textContent).not.toMatch(/Choose ferry|Route options/);
    await expect.element(title).not.toBeInTheDocument();
  } finally {
    registry.dispose();
  }
});

it("retries the same unknown write after a failed list refresh and clears it on denial", async () => {
  const change = setup();
  vi.mocked(useActiveInteractionTarget).mockReturnValue({ conversationId });
  const registry = AtomRegistry.make();
  const list = Atom.make<"ready" | "failed" | "loading" | "recovered" | "denied">("ready");
  const read = vi.mocked(useMatterRead).getMockImplementation()!;
  vi.mocked(useMatterRead).mockImplementation(function useTestRead(id, input) {
    const phase = useAtomValue(list);
    const result = read(id, input);
    if (input?.action !== "list" || phase === "ready") return result;
    if (phase === "recovered") return { ...result, data: { kind: "list", items: [] } };
    return {
      ...result,
      data: null,
      isSuccess: false,
      isPending: phase === "loading",
      error: phase === "loading" ? null : "Could not read matters",
      failure:
        phase === "denied"
          ? new EnvironmentAuthorizationError({
              requiredScope: AuthOrchestrationReadScope,
              message: "Access denied",
            })
          : null,
      refresh: () => registry.set(list, "loading"),
    };
  });
  change.mockImplementationOnce(async () => {
    registry.set(list, "failed");
    return null;
  });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const add = vi.spyOn(store, "addViewToResources");
  recentMessages
    .mockReset()
    .mockResolvedValue(
      timelineWindow([{ ...timelineItem("Original route", 1), sourceRef: source }]),
    );
  try {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <RegistryContext value={registry}>
          <SpaceStoreContext value={store}>
            <MatterResourceView resource={{ kind: "matter" }} container="resources" visible />
          </SpaceStoreContext>
        </RegistryContext>
      </GTProvider>,
      { router: false },
    );
    const choose = screen.getByRole("button", { name: "Choose a recent message" });
    await choose.click();
    await screen.getByRole("button", { name: "Original route" }).click();
    const title = screen.getByRole("textbox", { name: "Matter title" });
    await title.fill("Edited route");
    const create = screen.getByRole("button", { name: "Create matter" });
    const submit = create.element();
    await create.click();
    await expect.element(screen.getByText("Matter unavailable.")).toBeVisible();
    expect(submit.closest("[hidden][inert]")).not.toBeNull();
    await screen.getByRole("button", { name: "Refresh" }).click();
    await expect.element(screen.getByRole("status")).toBeVisible();
    expect(submit.closest("[hidden][inert]")).not.toBeNull();
    await act(() => registry.set(list, "recovered"));
    await expect.element(title).toHaveValue("Edited route");
    expect(change).toHaveBeenCalledTimes(1);
    expect(change.mock.calls[0]?.[0]).toMatchObject({
      action: "organize",
      requestId: expect.any(String),
      draft: { sources: [source], text: { title: "Edited route" } },
    });
    expect(recentMessages).toHaveBeenCalledTimes(1);
    await create.click();
    expect(change).toHaveBeenCalledTimes(2);
    expect(change.mock.calls[1]).toEqual(change.mock.calls[0]);
    expect(add).not.toHaveBeenCalled();
    await act(() => registry.set(list, "denied"));
    await expect.poll(() => submit.isConnected).toBe(false);
    await act(() => registry.set(list, "ready"));
    await expect.element(choose).toBeVisible();
    await expect.element(title).not.toBeInTheDocument();
    expect(screen.container.textContent).not.toContain("Original route");
  } finally {
    registry.dispose();
  }
});

it("drops a single invalidated picker source before reloading messages", async () => {
  const change = setup();
  vi.mocked(useActiveInteractionTarget).mockReturnValue({ conversationId });
  vi.mocked(useMatterChange).mockImplementation((_id, onFailure) => async (input) => {
    const result = await change(input);
    onFailure?.("target_invalidated");
    return result;
  });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  recentMessages
    .mockReset()
    .mockResolvedValueOnce(timelineWindow([{ ...timelineItem("Withdrawn", 1), sourceRef: source }]))
    .mockResolvedValueOnce(timelineWindow([]));
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <MatterResourceView resource={{ kind: "matter" }} container="resources" visible />
      </SpaceStoreContext>
    </GTProvider>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Choose a recent message" }).click();
  await screen.getByRole("button", { name: "Withdrawn" }).click();
  await screen.getByRole("button", { name: "Create matter" }).click();
  await expect.element(screen.getByText("No recent messages to choose from.")).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Matter title" }))
    .not.toBeInTheDocument();
  expect(screen.container.textContent).not.toContain("Withdrawn");
  expect(change).toHaveBeenCalledTimes(1);
  expect(recentMessages).toHaveBeenCalledTimes(2);
});

it("keeps a new picker draft when an earlier conversation's write settles", async () => {
  const change = setup();
  const receipt = Promise.withResolvers<{ matterId: string; version: number }>();
  change.mockReturnValueOnce(receipt.promise);
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const add = vi.spyOn(store, "addViewToResources");
  const target = createInteractionTargetStore({ storage: null });
  const away = ConversationId.make("away");
  const ready = readyProjection();
  vi.mocked(useExodusDomainProjection).mockReturnValue({
    ...ready,
    state: {
      ...ready.state,
      conversations: {
        ...ready.state.conversations,
        [away]: { ...ready.state.conversations[conversationId]!, conversationId: away },
      },
    },
  });
  target.setExplicitTarget({ conversationId }, "user-select");
  vi.mocked(useActiveInteractionTarget).mockImplementation(function useTestTarget() {
    return useSyncExternalStore(target.subscribeTarget, target.getActiveTarget);
  });
  recentMessages.mockResolvedValue(
    timelineWindow([{ ...timelineItem("Original message", 1), sourceRef: source }]),
  );
  const view = () => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <MatterResourceView resource={{ kind: "matter" }} container="resources" visible />
      </SpaceStoreContext>
    </GTProvider>
  );
  await using screen = await render(view(), { router: false });
  async function pick() {
    await screen.getByRole("button", { name: "Choose a recent message" }).click();
    await screen.getByRole("button", { name: "Original message" }).click();
  }
  await pick();
  await screen.getByRole("button", { name: "Create matter" }).click();
  expect(change).toHaveBeenCalledTimes(1);
  await act(() => target.setExplicitTarget({ conversationId: away }, "user-select"));
  const title = screen.getByRole("textbox", { name: "Matter title" });
  await expect.element(title).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Choose a recent message" }))
    .toBeVisible();
  await act(() => target.setExplicitTarget({ conversationId }, "user-select"));
  await pick();
  await title.fill("New draft");
  receipt.resolve({ matterId, version: 1 });
  await receipt.promise;
  await expect.element(title).toHaveValue("New draft");
  expect(add).not.toHaveBeenCalled();
});

it.each(["environment", "source", "close"])(
  "ignores a completed write after the proposal changes by %s",
  async (transition) => {
    const change = setup();
    const receipt = Promise.withResolvers<{ matterId: string; version: number }>();
    change.mockReturnValueOnce(receipt.promise);
    const onOpen = vi.fn(() => true);
    const onClose = vi.fn();
    const view = (replaced: boolean) => (
      <GTProvider locale="en" translations={{ en: {} }}>
        {(!replaced || transition !== "close") && (
          <OrganizeMessage
            environmentId={
              replaced && transition === "environment" ? EnvironmentId.make("other") : environmentId
            }
            source={
              replaced && transition === "source"
                ? { ...source, sourceId: SourceId.make("other") }
                : source
            }
            text={replaced ? "New proposal" : "Old proposal"}
            onOpen={onOpen}
            onClose={onClose}
          />
        )}
      </GTProvider>
    );
    await using screen = await render(view(false));
    await screen.getByRole("button", { name: "Create matter" }).click();
    expect(change).toHaveBeenCalledTimes(1);
    await screen.rerender(view(true));
    receipt.resolve({ matterId, version: 1 });
    await receipt.promise;
    const title = screen.getByRole("textbox", { name: "Matter title" });
    if (transition === "close") await expect.element(title).not.toBeInTheDocument();
    else await expect.element(title).toHaveValue("New proposal");
    expect(onOpen).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  },
);

it("requires explicit read access before each direct change and sends no private text", async () => {
  const change = setup();
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <MatterResourceView visible container="resources" resource={{ kind: "matter", matterId }} />
      </SpaceStoreContext>
    </GTProvider>,
  );
  await screen.getByRole("button", { name: /Only me/ }).click();
  await expect.element(screen.getByText("Ongoing collaboration")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Maple" }).click();
  await screen.getByText("Ongoing collaboration", { exact: true }).click();
  const grant = screen.getByRole("button", { name: "Allow collaboration" });
  const progress = screen.getByRole("checkbox", { name: "Progress", exact: true });
  const append = screen.getByRole("checkbox", { name: "Append to progress" });
  const replace = screen.getByRole("checkbox", { name: "Replace next step" });
  await expect.element(grant).toBeDisabled();
  await expect.element(append).toBeDisabled();
  await expect.element(replace).toBeDisabled();
  await progress.click();
  await expect.element(append).not.toBeChecked();
  await append.click();
  await progress.click();
  await expect.element(append).not.toBeChecked();
  await expect.element(append).toBeDisabled();
  await screen.getByRole("checkbox", { name: "Next step", exact: true }).click();
  await replace.click();
  expect(change).not.toHaveBeenCalled();
  await grant.click();
  expect(change).toHaveBeenCalledExactlyOnceWith({
    action: "collaborate",
    matterId,
    botId,
    expectedVersion: 2,
    requestId: expect.any(String),
    readFields: ["next"],
    appendProgress: false,
    replaceNext: true,
  });
  store.dispose();
});

it("shows who changed the matter and revokes ongoing access separately from a snapshot", async () => {
  const change = setup(false, {
    ...latest,
    shares: [{ botId, snapshotId: "snapshot", text: latest.text, suggestion: null }],
    collaborations: [
      {
        botId,
        collaborationId: "grant",
        readFields: ["next"],
        appendProgress: false,
        replaceNext: true,
      },
    ],
    collaborationChanges: [
      {
        changeId: "update",
        botId,
        collaborationId: "grant",
        basedOnVersion: 1,
        version: 2,
        progress: "Tickets booked",
        next: "Saturday",
        beforeProgress: "Route chosen",
        beforeNext: "Private previous step",
        occurredAt: "2026-12-16T10:00:00.000Z",
      },
    ],
  });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <MatterResourceView visible container="resources" resource={{ kind: "matter", matterId }} />
      </SpaceStoreContext>
    </GTProvider>,
  );
  await screen.getByText("Collaboration history").click();
  await expect.element(screen.getByText("Maple · v1 → v2 · Progress, Next step")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Private previous step");
  await screen.getByText("Maple · v1 → v2 · Progress, Next step").click();
  await expect.element(screen.getByText("Private previous step")).toBeVisible();
  await expect.element(screen.getByText("Route chosen")).toBeVisible();
  await expect.element(screen.getByText("Tickets booked")).toBeVisible();
  await screen.getByRole("button", { name: "Correct current matter" }).click();
  await expect.element(screen.getByRole("textbox", { name: "Next step" })).toHaveValue("Saturday");
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  await screen.getByRole("button", { name: /Collaborating with Maple/ }).click();
  await expect.element(screen.getByRole("checkbox", { name: "Replace next step" })).toBeChecked();
  await expect.element(screen.getByRole("button", { name: "Stop sharing" })).toBeVisible();
  await screen.getByRole("button", { name: "Stop collaboration" }).click();
  expect(change).toHaveBeenCalledExactlyOnceWith({
    action: "revokeCollaboration",
    matterId,
    botId,
    expectedVersion: 2,
    requestId: expect.any(String),
  });
  store.dispose();
});

it("shares only the approved text with the selected Bot", async () => {
  const change = setup(false, {
    ...latest,
    text: { ...latest.text, decisions: "Private", progress: "Private", questions: ["Private?"] },
  });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const Sheet = await store.registry.loadView("matter");
  if (!Sheet) throw new Error("Missing matter");
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <Sheet visible container="resources" resource={{ kind: "matter", matterId }} />
      </SpaceStoreContext>
    </GTProvider>,
  );
  await screen.getByRole("button", { name: /Only me/ }).click();
  await screen.getByRole("button", { name: "Maple" }).click();
  await screen.getByRole("textbox", { name: "Shared title" }).fill("Day trip");
  await screen.getByRole("textbox", { name: "Goal" }).fill("");
  expect(change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Share text" }).click();
  expect(change).toHaveBeenCalledWith({
    action: "share",
    matterId,
    botId,
    expectedVersion: 2,
    requestId: expect.any(String),
    text: { ...latest.text, title: "Day trip", goal: "" },
  });
});
it("keeps a share draft across Feed refresh and requires review on version change", async () => {
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const view = () => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <MatterResourceView visible container="resources" resource={{ kind: "matter", matterId }} />
      </SpaceStoreContext>
    </GTProvider>
  );
  setup();
  await using screen = await render(view());
  await screen.getByRole("button", { name: /Only me/ }).click();
  const maple = screen.getByRole("button", { name: "Maple" });
  await maple.click();
  const title = screen.getByRole("textbox", { name: "Shared title" });
  const goal = screen.getByRole("textbox", { name: "Goal" });
  const next = screen.getByRole("textbox", { name: "Next step" });
  const share = screen.getByRole("button", { name: "Share text" });
  await title.fill("Day trip");
  await goal.fill("");
  await next.fill("Bring boots");
  setup(false, null);
  await screen.rerender(view());
  await expect.element(screen.getByRole("heading", { name: "Lake walk" })).not.toBeInTheDocument();
  await expect.element(title).not.toBeInTheDocument();
  await expect.element(share).not.toBeInTheDocument();
  setup();
  await screen.rerender(view());
  await expect.element(maple).toHaveAttribute("aria-pressed", "true");
  await expect.element(title).toHaveValue("Day trip");
  await expect.element(goal).toHaveValue("");
  await expect.element(next).toHaveValue("Bring boots");
  await expect.element(share).toBeEnabled();

  setup(false, null);
  await screen.rerender(view());
  const updated = { ...latest, card: { ...latest.card, version: 3 } };
  const change = setup(false, updated);
  await screen.rerender(view());
  await expect.element(share).toBeDisabled();
  await next.fill("Bring two pairs");
  await expect.element(share).toBeDisabled();
  await screen.getByRole("button", { name: "Use latest version" }).click();
  expect(change).not.toHaveBeenCalled();
  await share.click();
  expect(change).toHaveBeenCalledExactlyOnceWith({
    action: "share",
    matterId,
    botId,
    expectedVersion: 3,
    requestId: expect.any(String),
    text: { ...latest.text, title: "Day trip", goal: "", next: "Bring two pairs" },
  });
  setup(true, updated);
  await screen.rerender(view());
  setup(false, updated);
  await screen.rerender(view());
  await expect.element(title).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Only me/ }).click();
  await maple.click();
  await expect.element(title).toHaveValue(latest.text.title);
  await title.fill("Private draft");
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(EnvironmentId.make("another"));
  await screen.rerender(view());
  await expect.element(title).not.toBeInTheDocument();
  store.dispose();
});
it.each([false, true])("reviews the exact suggestion with readOnly=%s", async (readOnly) => {
  const change = setup(readOnly, {
    ...latest,
    shares: [
      {
        botId,
        snapshotId: "snap",
        text: latest.text,
        suggestion: { progress: "Forecast available", next: "Sunday" },
      },
    ],
  });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const Sheet = await store.registry.loadView("matter");
  if (!Sheet) throw new Error("Missing matter");
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <Sheet visible container="resources" resource={{ kind: "matter", matterId }} />
      </SpaceStoreContext>
    </GTProvider>,
  );
  await screen.getByRole("button", { name: /Suggestions/ }).click();
  await expect.element(screen.getByText("Sunday")).toBeVisible();
  expect(change).not.toHaveBeenCalled();
  const accept = screen.getByRole("button", { name: "Accept suggestion" });
  if (readOnly) {
    await expect.element(accept).not.toBeInTheDocument();
  } else {
    await accept.click();
    expect(change).toHaveBeenCalledWith({
      action: "review",
      decision: "accept",
      snapshotId: "snap",
      matterId,
      botId,
      expectedVersion: 2,
      requestId: expect.any(String),
    });
  }
});
it("opens the original card into the latest sheet and keeps unsaved text on conflict", async () => {
  const change = setup();
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const add = vi.spyOn(store, "addViewToResources");
  const Sheet = await store.registry.loadView("matter");
  if (!Sheet) throw new Error("Matter view missing");
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <div
          data-exodus-shell=""
          style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 320px", height: 520 }}
        >
          <div>
            <MatterTimeline environmentId={environmentId} active sources={[source]}>
              <MatterMessage source={source} text="Lake" />
            </MatterTimeline>
          </div>
          <Sheet visible container="resources" resource={{ kind: "matter", matterId }} />
        </div>
      </SpaceStoreContext>
    </GTProvider>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Open matter · Day trip" }).click();
  expect(add).toHaveBeenCalledWith({ kind: "matter", matterId });
  await expect.element(screen.getByRole("heading", { name: "Lake walk" })).toBeVisible();
  await screen.getByRole("button", { name: "Edit" }).click();
  const title = screen.getByRole("textbox", { name: "Matter title" });
  await title.fill("A longer walk");
  await screen.getByRole("button", { name: "Save" }).click();
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "editText",
      matterId,
      expectedVersion: 2,
      text: { ...latest.text, title: "A longer walk" },
    }),
  );
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(title).toHaveValue("A longer walk");
});
it("only appends a reply to the chosen matter on confirmation", async () => {
  const change = setup();
  const reply = { ...source, sourceId: SourceId.make("reply") };
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <MatterTimeline environmentId={environmentId} active sources={[reply]}>
        <div data-slot="conversation-timeline-row">
          <article data-slot="conversation-timeline-message" data-author="user">
            Bring a camera
          </article>
          <MatterMessage selected source={reply} text="Bring a camera" />
        </div>
      </MatterTimeline>
    </GTProvider>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Organize as a matter" }).click();
  await screen.getByText("Add to an existing matter").click();
  await screen.getByRole("button", { name: "Lake walk" }).click();
  expect(change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Add progress" }).click();
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "editText",
      matterId,
      expectedVersion: 2,
      source: reply,
      text: { ...latest.text, progress: "Bring a camera" },
    }),
  );
});
it("retains progress through access refresh and requires review before appending to a changed matter", async () => {
  const view = (id = environmentId) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <OrganizeMessage
        environmentId={id}
        source={source}
        text="Initial message"
        onClose={vi.fn()}
        onOpen={() => true}
      />
    </GTProvider>
  );
  setup();
  await using screen = await render(view());
  await screen.getByText("Add to an existing matter").click();
  await screen.getByRole("button", { name: "Lake walk" }).click();
  const note = screen.getByRole("textbox", { name: "Progress" });
  const add = screen.getByRole("button", { name: "Add progress" });
  await note.fill("Take a camera");
  setup(false, null);
  await screen.rerender(view());
  await expect.element(note).not.toBeInTheDocument();
  await expect.element(add).not.toBeInTheDocument();
  const first = setup();
  vi.mocked(useMatterChange).mockImplementation((_id, onFailure) => async (input) => {
    const result = await first(input);
    onFailure?.("version_conflict");
    return result;
  });
  await screen.rerender(view());
  await expect.element(note).toHaveValue("Take a camera");
  await add.click();
  await expect.element(screen.getByRole("button", { name: "Refresh" })).toBeVisible();
  await expect.element(add).toBeDisabled();
  await expect.element(note).toHaveValue("Take a camera");
  const original = first.mock.calls[0]![0];
  expect(original).toMatchObject({ action: "editText", expectedVersion: 2 });

  setup(false, null);
  await screen.rerender(view());
  const updated = {
    ...latest,
    card: { ...latest.card, version: 3 },
    text: { ...latest.text, progress: "Booked train", next: "Sunday" },
  };
  setup(false, updated);
  await screen.rerender(view());
  await expect.element(note).toHaveValue("Take a camera");
  await expect.element(add).toBeDisabled();
  await expect.element(screen.getByText("Booked train")).toBeVisible();
  setup(false, null);
  await screen.rerender(view());
  await expect.element(screen.getByText("Booked train")).not.toBeInTheDocument();
  const change = setup(false, updated);
  await screen.rerender(view());
  await screen.getByRole("button", { name: "Use latest version" }).click();
  expect(change).not.toHaveBeenCalled();
  await add.click();
  expect(change).toHaveBeenCalledExactlyOnceWith({
    action: "editText",
    matterId,
    source,
    expectedVersion: 3,
    requestId: expect.any(String),
    text: { ...updated.text, progress: "Booked train\n\nTake a camera" },
  });
  expect(change.mock.calls[0]![0].requestId).not.toBe(original.requestId);
  await screen.getByText("Lake walk", { exact: true }).first().click();
  await screen.getByRole("button", { name: "New matter" }).click();
  await expect.element(screen.getByRole("textbox", { name: "Goal" })).toHaveValue("");
  await screen.getByText("Add to an existing matter").click();
  await screen.getByRole("button", { name: "Lake walk" }).click();
  await expect.element(note).toHaveValue("Initial message");
  await note.fill("Only in this environment");
  await screen.rerender(view(EnvironmentId.make("another")));
  await expect.element(note).not.toBeInTheDocument();
  await screen.getByText("Add to an existing matter").click();
  await screen.getByRole("button", { name: "Lake walk" }).click();
  await expect.element(note).toHaveValue("Initial message");
});

it("keeps ordinary messages free of matter creation controls until explicitly selected", async () => {
  const change = setup();
  const fresh = { ...source, sourceId: SourceId.make("ordinary-message") };
  const scene = (selected: boolean) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <MatterTimeline environmentId={environmentId} active sources={[fresh]}>
        <div data-slot="conversation-timeline-row">
          <article data-slot="conversation-timeline-message" data-author="assistant">
            A normal conversation.
          </article>
          <MatterMessage source={fresh} text="A normal conversation." selected={selected} />
        </div>
      </MatterTimeline>
    </GTProvider>
  );
  await using screen = await render(scene(false), { router: false });
  await expect
    .element(screen.getByRole("button", { name: "Organize as a matter" }))
    .not.toBeInTheDocument();
  await screen.rerender(scene(true));
  await expect.element(screen.getByRole("button", { name: "Organize as a matter" })).toBeVisible();
  expect(change).not.toHaveBeenCalled();
  await screen.rerender(scene(false));
  await expect
    .element(screen.getByRole("button", { name: "Organize as a matter" }))
    .not.toBeInTheDocument();
});

it("hides organization for read-only viewers", async () => {
  setup(true);
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <MatterTimeline environmentId={environmentId} active sources={[source]}>
        <MatterMessage source={source} text="Lake" />
        <MatterMessage
          selected
          source={{ ...source, sourceId: SourceId.make("other") }}
          text="Another idea"
        />
      </MatterTimeline>
    </GTProvider>,
    { router: false },
  );
  await expect.element(screen.getByText("Day trip")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Organize as a matter" }))
    .not.toBeInTheDocument();
});

it("creates a private matter from the reviewed title, goal and next step, then opens that sheet", async () => {
  const change = setup();
  change.mockResolvedValue({ matterId, version: 1 });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const add = vi.spyOn(store, "addViewToResources");
  const fresh = { ...source, sourceId: SourceId.make("new") };
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <MatterTimeline environmentId={environmentId} active sources={[fresh]}>
          <div data-slot="conversation-timeline-row">
            <article data-slot="conversation-timeline-message" data-author="assistant">
              Walk to the lake
            </article>
            <MatterMessage selected source={fresh} text={"## Day out\nWalk to the lake"} />
          </div>
        </MatterTimeline>
      </SpaceStoreContext>
    </GTProvider>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Organize as a matter" }).click();
  const title = screen.getByRole("textbox", { name: "Matter title" });
  await expect.element(title).toHaveValue("Day out");
  await expect
    .element(screen.getByRole("textbox", { name: "Goal" }))
    .toHaveValue("Walk to the lake");
  await title.fill("Lake walk");
  await screen.getByRole("textbox", { name: "Next step" }).fill("Pick a day");
  expect(change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Create matter" }).click();
  expect(change).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      action: "organize",
      draft: {
        sources: [fresh],
        documentIds: [],
        text: {
          title: "Lake walk",
          goal: "Walk to the lake",
          decisions: "",
          progress: "",
          questions: [],
          next: "Pick a day",
        },
      },
    }),
  );
  expect(add).toHaveBeenCalledWith({ kind: "matter", matterId });
});

it("distinguishes a failed revocation from an acknowledged change to the current sharing list", async () => {
  const shared = {
    ...latest,
    shares: [{ botId, snapshotId: "shared", text: latest.text, suggestion: null }],
  };
  setup(false, shared);
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const Sheet = await store.registry.loadView("matter");
  if (!Sheet) throw new Error("Missing matter");
  const view = () => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <Sheet visible container="resources" resource={{ kind: "matter", matterId }} />
      </SpaceStoreContext>
    </GTProvider>
  );
  await using screen = await render(view());
  await screen.getByRole("button", { name: /Shared with Maple/ }).click();
  await expect.element(screen.getByText(/You decide which updates/)).toBeVisible();
  await expect.element(screen.getByText(/leaves previously sent text/)).toBeVisible();
  await screen.getByRole("button", { name: "Update shared text" }).click();
  const title = screen.getByRole("textbox", { name: "Shared title" });
  await title.fill("Replacement");
  setup(false, null);
  await screen.rerender(view());
  await expect.element(title).not.toBeInTheDocument();
  await expect.element(screen.getByText("Shared text")).not.toBeInTheDocument();
  const change = setup(false, shared);
  await screen.rerender(view());
  await expect.element(title).toHaveValue("Replacement");
  const revoke = screen.getByRole("button", { name: "Stop sharing" });
  await revoke.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(title).toHaveValue("Replacement");
  await expect.element(screen.getByText(/Sharing stopped/)).not.toBeInTheDocument();
  change.mockResolvedValueOnce({ matterId, version: 3 });
  await revoke.click();
  expect(change).toHaveBeenLastCalledWith({
    action: "revoke",
    matterId,
    expectedVersion: 2,
    requestId: expect.any(String),
    botId,
  });
  await expect.element(screen.getByText(/Sharing stopped/)).not.toBeInTheDocument();
  setup(false, { ...latest, card: { ...latest.card, version: 3 } });
  await screen.rerender(view());
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Sharing stopped for Maple. Text already sent stays in the chat.");
  await screen.getByRole("button", { name: /Only me/ }).click();
  await screen.getByRole("button", { name: "Maple" }).click();
  await expect.element(screen.getByText(/No current access/)).toBeVisible();
  await expect.element(title).toHaveValue(latest.text.title);
  await expect.element(revoke).not.toBeInTheDocument();
  store.dispose();
});

const event = {
  source: { sourceId: SourceId.make("feed-source"), revision: Revision.make(4) },
  subscriptionId: ObservationSubscriptionId.make("feed"),
  eventId: ObservationEventId.make("addition"),
};

it("verifies the original revision on every open and records focus only for an exact route", async () => {
  setup(true, { ...latest, evidence: [event] });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const registry = AtomRegistry.make();
  const resource = {
    kind: "observation" as const,
    subscriptionId: event.subscriptionId,
    eventId: event.eventId,
    sourceId: event.source.sourceId,
  };
  const target = { ...resource, sourceRevision: event.source.revision };
  const observationEvent = {
    subscriptionVersion: PositiveInt.make(3),
    eventId: event.eventId,
    occurredAt: "2026-12-16T00:00:00Z",
    summaryTitle: "Verified event",
  };
  const route = { resource, ...event.source, observationEvent };
  focus.resolve
    .mockResolvedValueOnce({ _tag: "Success", value: { status: "denied" } })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: { status: "allowed", route: { ...route, revision: Revision.make(5) } },
    })
    .mockResolvedValueOnce({ _tag: "Success", value: { status: "allowed", route } });
  try {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <RegistryContext value={registry}>
          <SpaceStoreContext value={store}>
            <MatterResourceView
              visible
              container="resources"
              resource={{ kind: "matter", matterId }}
            />
          </SpaceStoreContext>
        </RegistryContext>
      </GTProvider>,
    );
    const add = vi.spyOn(store, "addViewToResources");
    const open = screen.getByRole("button", { name: "Original event 1" });
    await expect.element(screen.getByRole("button", { name: /Unlink/ })).not.toBeInTheDocument();
    await open.click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(registry.get(observationFocusReceipts).size).toBe(0);
    await open.click();
    expect(add).not.toHaveBeenCalled();
    expect(registry.get(observationFocusReceipts).size).toBe(0);
    await open.click();
    expect(focus.resolve.mock.calls).toEqual(
      Array.from({ length: 3 }, () => [
        { environmentId, input: { target, includeObservationEvent: true } },
      ]),
    );
    expect(add).toHaveBeenCalledExactlyOnceWith(target);
    const receipt = registry.get(observationFocusReceipts).get(resourceRefIdentityKey(target));
    expect(receipt).toMatchObject({ environmentId, generation: 7, summary: observationEvent });
    expect(receipt?.session).toBe(focus.session);
    expect(screen.container.textContent).not.toContain(observationEvent.summaryTitle);
  } finally {
    registry.dispose();
    store.dispose();
  }
});

it("keeps edits through a failed save and removes unavailable evidence by its original index", async () => {
  const change = setup(false, { ...latest, evidence: [event] });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const view = () => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <div style={{ width: 320 }}>
          <MatterResourceView
            visible
            container="resources"
            resource={{ kind: "matter", matterId }}
          />
        </div>
      </SpaceStoreContext>
    </GTProvider>
  );
  await using screen = await render(view());
  const unlink = screen.getByRole("button", { name: "Unlink event 1" });
  await unlink.click();
  expect(change).toHaveBeenCalledWith({
    action: "unlinkEvidence",
    matterId,
    expectedVersion: latest.card.version,
    source: event.source,
    requestId: expect.any(String),
  });
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await screen.getByRole("button", { name: "Edit", exact: true }).click();
  const title = screen.getByRole("textbox", { name: "Matter title" });
  await title.fill("Keep this title");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(change).toHaveBeenLastCalledWith({
    action: "editText",
    matterId,
    expectedVersion: latest.card.version,
    requestId: expect.any(String),
    text: { ...latest.text, title: "Keep this title" },
  });
  setup(false, null);
  await screen.rerender(view());
  await expect.element(title).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Save" })).not.toBeInTheDocument();
  const cleanup = setup(false, { ...latest, evidence: [{ unavailableIndex: 1 }] });
  await screen.rerender(view());
  await expect.element(title).toHaveValue("Keep this title");
  await expect.element(screen.getByText("Source unavailable")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Original event/ }))
    .not.toBeInTheDocument();
  await expect.element(unlink).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  const sheet = screen.container.querySelector<HTMLElement>('[data-slot="matter-sheet"]')!;
  expect(sheet.scrollWidth).toBeLessThanOrEqual(sheet.clientWidth);
  cleanup.mockResolvedValueOnce({ matterId, version: 3 });
  await screen.getByRole("button", { name: "Unlink source 1" }).click();
  expect(cleanup).toHaveBeenCalledWith({
    action: "unlinkEvidence",
    matterId,
    expectedVersion: latest.card.version,
    unavailableIndex: 1,
    requestId: expect.any(String),
  });
  setup(false, { ...latest, card: { ...latest.card, version: 3 } });
  await screen.rerender(view());
  await expect.element(screen.getByText("Related activity")).not.toBeInTheDocument();
  store.dispose();
});
