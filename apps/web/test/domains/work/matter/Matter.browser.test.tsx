import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  BotId,
  EntityVersion,
  EnvironmentId,
  SourceId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { useExodusDomainProjection } from "~/environments/exodus";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { useEnvironmentScope } from "~/environments/access";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { createSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { MatterTimeline, MatterMessage } from "~/domains/work/matter/MatterTimeline";
import MatterResourceView from "~/domains/work/matter/MatterResourceView";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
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
import { render } from "../../../render";
import "~/index.css";

vi.mock(import("~/environments/access"), { spy: true });
vi.mock(import("~/environments/exodus"), { spy: true });
vi.mock(import("~/environments/environments"), { spy: true });
vi.mock(import("~/domains/work/matter/matterQueries"));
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
  discussions: [],
  shares: [],
};

const botId = BotId.make("maple");
function setup(readOnly = false, opened = latest, empty = false) {
  vi.mocked(useExodusDomainProjection).mockReturnValue({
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
  });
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
    isPending: false,
    isSuccess: true,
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
  const change = setup(false, shared);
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
  const revoke = screen.getByRole("button", { name: "Stop sharing" });
  await revoke.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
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
  await expect.element(revoke).not.toBeInTheDocument();
  store.dispose();
});
