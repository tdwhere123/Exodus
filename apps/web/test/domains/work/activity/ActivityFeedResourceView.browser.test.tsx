import { selectPhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { ActivityFeedWorkspaceProps } from "~/domains/work/activity/ActivityFeedWorkspace";
import ActivityFeedResourceView from "~/domains/work/activity/ActivityFeedResourceView";
import { render } from "../../../render";

const mocked = vi.hoisted(() => ({ resolve: vi.fn(), open: vi.fn() }));
const environmentId = EnvironmentId.make("activity-host");
const source = {
  kind: "conversation",
  conversationId: ConversationId.make("inspect-source"),
  presentation: "timeline",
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
  useExodusPhysicalResource: () => ({
    admission: { status: "ready", state: null },
    hostResources: { status: "ready", state: null },
    telemetry: { status: "ready", state: null },
    waitSummary: selectPhysicalResourceWaitSummary(null, null),
  }),
}));

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: (command: string) => (command === "resolve-resource" ? mocked.resolve : vi.fn()),
}));

vi.mock("~/space/spaceStore", () => ({
  defaultSpaceStore: { openResourceInTemporaryLayer: mocked.open },
}));

vi.mock("~/domains/work/activity/ActivityFeedWorkspace", () => ({
  ActivityFeedWorkspace: ({ onInspectTarget }: ActivityFeedWorkspaceProps) => (
    <button
      type="button"
      onClick={() => onInspectTarget?.(source, { title: "Source", sourceLabel: "Conversation" })}
    >
      Inspect source
    </button>
  ),
}));

it("keeps the active target and retries the same host lookup after transport failure", async () => {
  mocked.resolve.mockResolvedValue({ _tag: "Failure" });
  const current = ConversationId.make("current-conversation");
  defaultInteractionTargetStore.setExplicitTarget({ conversationId: current }, "user-select");

  try {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ActivityFeedResourceView
          container="resources"
          resource={{ kind: "activity-feed", filter: {} }}
          visible
        />
      </GTProvider>,
      { router: false },
    );
    await screen.getByRole("button", { name: "Inspect source" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not verify access to this source. Try again.Retry");
    expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(current);
    expect(mocked.open).not.toHaveBeenCalled();

    await screen.getByRole("button", { name: "Retry" }).click();
    expect(mocked.resolve.mock.calls).toEqual([
      [{ environmentId, input: { target: source } }],
      [{ environmentId, input: { target: source } }],
    ]);
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(current);
    expect(mocked.open).not.toHaveBeenCalled();
  } finally {
    defaultInteractionTargetStore.setExplicitTarget(null, "user-select");
  }
});
