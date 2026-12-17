import { selectPhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ConversationId, EnvironmentId, SourceId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createSpaceStore, defaultSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import type { ActivityFeedWorkspaceProps } from "~/domains/work/activity/ActivityFeedWorkspace";
import ActivityFeedResourceView from "~/domains/work/activity/ActivityFeedResourceView";
import { render } from "../../../render";

const mocked = vi.hoisted(() => ({ resolve: vi.fn() }));
const environmentId = EnvironmentId.make("activity-host");
const source = {
  kind: "conversation",
  conversationId: ConversationId.make("inspect-source"),
  presentation: "timeline",
} as const;
const artifact = {
  kind: "artifact",
  artifactId: "design-notes",
  sourceId: SourceId.make("design-notes-source"),
} as const;

vi.mock("~/environments/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/environments")>();
  return {
    ...actual,
    usePrimaryEnvironmentId: () => environmentId,
    readPrimaryEnvironmentId: () => environmentId,
  };
});

vi.mock("~/environments/exodus", () => ({
  exodusStreams: { openDeepLink: "resolve-resource", observationSnapshot: "observation-snapshot" },
  useExodusDomainProjection: () => ({
    status: "ready",
    state: emptyDomainProjectionState,
    error: null,
  }),
  useExodusObservationProjection: () => ({
    status: "ready",
    state: emptyObservationProjectionState,
    error: null,
  }),
  useExodusPassivePhysicalResource: () => ({
    admission: { status: "ready", state: null },
    hostResources: { status: "ready", state: null },
    telemetry: { status: "ready", state: null },
    waitSummary: selectPhysicalResourceWaitSummary(null, null),
  }),
}));

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: (command: string) => (command === "resolve-resource" ? mocked.resolve : vi.fn()),
}));

vi.mock("~/domains/work/activity/ActivityFeedWorkspace", () => ({
  ActivityFeedWorkspace: ({ onInspectTarget, inspectNotice }: ActivityFeedWorkspaceProps) => (
    <>
      <button
        type="button"
        onClick={() => onInspectTarget?.(source, { title: "Source", sourceLabel: "Conversation" })}
      >
        Inspect source
      </button>
      <button
        type="button"
        onClick={() => onInspectTarget?.(artifact, { title: "Source", sourceLabel: "Artifact" })}
      >
        Inspect artifact
      </button>
      {inspectNotice && <span role="status">{inspectNotice}</span>}
    </>
  ),
}));

function renderActivity(store = defaultSpaceStore) {
  return render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <ActivityFeedResourceView
          container="resources"
          resource={{ kind: "activity-feed", filter: {} }}
          visible
        />
      </SpaceStoreContext>
    </GTProvider>,
    { router: false },
  );
}

it.each(["selected", "fallback", "rejected"] as const)(
  "opens a conversation in the activity pane and only selects a successfully requested chat (%s)",
  async (scenario) => {
    const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
    using open = vi.spyOn(store, "openResourceInTemporaryLayer");
    using globalOpen = vi
      .spyOn(defaultSpaceStore, "openResourceInTemporaryLayer")
      .mockReturnValue(false);
    if (scenario !== "selected") open.mockReturnValueOnce(false);
    const current = ConversationId.make("original-chat");
    defaultInteractionTargetStore.setExplicitTarget({ conversationId: current }, "user-select");
    const conversationId =
      scenario === "fallback" ? ConversationId.make("fallback-chat") : source.conversationId;
    mocked.resolve.mockResolvedValueOnce({
      _tag: "Success",
      value: {
        status: "allowed",
        route: {
          resource: scenario === "fallback" ? artifact : source,
          conversationId,
        },
      },
    });
    try {
      await using screen = await renderActivity(store);
      const name = scenario === "fallback" ? "Inspect artifact" : "Inspect source";
      await screen.getByRole("button", { name }).click();
      expect(globalOpen).not.toHaveBeenCalled();
      await expect.poll(() => open.mock.calls.length).toBe(scenario === "fallback" ? 2 : 1);
      expect(open).toHaveBeenLastCalledWith(
        { ...source, conversationId },
        { container: "activity" },
      );
      if (scenario === "rejected") {
        await expect.element(screen.getByRole("status")).toBeVisible();
        expect(store.getSnapshot().temporaryStack).toHaveLength(0);
      } else {
        const { extras } = store.getSnapshot().effectiveLayout.activity;
        expect(
          extras.views.find((view) => view.identityKey === extras.activeKey)?.resource,
        ).toEqual({ ...source, conversationId });
      }
      expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(
        scenario === "selected" ? conversationId : current,
      );
    } finally {
      defaultInteractionTargetStore.setExplicitTarget(null, "user-select");
      store.dispose();
    }
  },
);

it("does not open a late source in another space even when the chat stays selected", async () => {
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  using globalOpen = vi
    .spyOn(defaultSpaceStore, "openResourceInTemporaryLayer")
    .mockReturnValue(false);
  const lookup = Promise.withResolvers<unknown>();
  mocked.resolve.mockReturnValueOnce(lookup.promise);
  const current = ConversationId.make("unchanged-chat");
  defaultInteractionTargetStore.setExplicitTarget({ conversationId: current }, "user-select");
  try {
    await using screen = await renderActivity(store);
    await screen.getByRole("button", { name: "Inspect source" }).click();
    store.createSpace({ name: "Other", mode: "blank" });
    lookup.resolve({
      _tag: "Success",
      value: { status: "allowed", route: { resource: source } },
    });
    await lookup.promise;
    expect(globalOpen).not.toHaveBeenCalled();
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(current);
  } finally {
    defaultInteractionTargetStore.setExplicitTarget(null, "user-select");
    store.dispose();
  }
});

it("ignores a late chat lookup after the user has chosen a different target", async () => {
  const next = ConversationId.make("new-chat");
  using open = vi.spyOn(defaultSpaceStore, "openResourceInTemporaryLayer").mockReturnValue(true);
  const lookup = Promise.withResolvers<unknown>();
  mocked.resolve.mockReturnValueOnce(lookup.promise);
  try {
    await using screen = await renderActivity();
    await screen.getByRole("button", { name: "Inspect source" }).click();
    defaultInteractionTargetStore.setExplicitTarget({ conversationId: next }, "user-select");
    lookup.resolve({
      _tag: "Success",
      value: { status: "allowed", route: { resource: source } },
    });
    await lookup.promise;
    expect(open).not.toHaveBeenCalled();
    expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(next);
  } finally {
    defaultInteractionTargetStore.setExplicitTarget(null, "user-select");
  }
});

it("keeps the active target and retries the same host lookup after transport failure", async () => {
  using open = vi.spyOn(defaultSpaceStore, "openResourceInTemporaryLayer");
  mocked.resolve.mockClear();
  mocked.resolve.mockResolvedValue({ _tag: "Failure" });
  const current = ConversationId.make("current-conversation");
  defaultInteractionTargetStore.setExplicitTarget({ conversationId: current }, "user-select");

  try {
    await using screen = await renderActivity();
    await screen.getByRole("button", { name: "Inspect source" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not verify access to this source. Try again.Retry");
    expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(current);
    expect(open).not.toHaveBeenCalled();

    await screen.getByRole("button", { name: "Retry" }).click();
    expect(mocked.resolve.mock.calls).toEqual([
      [{ environmentId, input: { target: source } }],
      [{ environmentId, input: { target: source } }],
    ]);
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(current);
    expect(open).not.toHaveBeenCalled();
  } finally {
    defaultInteractionTargetStore.setExplicitTarget(null, "user-select");
  }
});
