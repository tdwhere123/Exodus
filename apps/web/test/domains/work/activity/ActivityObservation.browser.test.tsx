import { RegistryContext } from "@effect/atom-react";
import { selectPhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import { ObservationEvent, ObservationSubscription } from "@exodus/contracts/observation";
import { EntityVersion, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefOf } from "@exodus/contracts/protocol/resource-ref";
import { type Atom, AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { connectionAtomRuntime } from "~/connection/runtime";
import ObservationResourceView from "~/domains/environment/observation/ObservationResourceView";
import ActivityFeedResourceView from "~/domains/work/activity/ActivityFeedResourceView";
import { useMatterChange, useMatterRead } from "~/domains/work/matter/matterQueries";
import { useEnvironmentScope } from "~/environments/access";
import { useExodusObservationProjection } from "~/environments/exodus";
import { observationFocusReceipts } from "~/environments/observationFocusReceipts";
import { primaryEnvironmentIdAtom } from "~/environments/primaryEnvironment";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import { act, render } from "../../../render";
import "~/index.css";

const command = vi.hoisted(() => vi.fn());
vi.mock("@exodus/client-runtime/transport/rpc", async (original) => {
  const actual = await original<typeof import("@exodus/client-runtime/transport/rpc")>();
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const generation = Atom.make(1);
  const connection = Atom.make(AsyncResult.success([{ phase: "connected" }, Option.some({})]));
  return {
    ...actual,
    environmentSessionGenerationAtom: () => generation,
    environmentConnectionAtom: () => connection,
    runAtomCommand: command,
  };
});
vi.mock("~/environments/primaryEnvironment", async (original) => ({
  ...(await original<typeof import("~/environments/primaryEnvironment")>()),
  primaryEnvironmentIdAtom: (await import("effect/reactivity")).Atom.make("feed-host"),
}));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  useEnvironment: () => ({ connection: { phase: "connected" } }),
  readPrimaryEnvironmentId: () => "feed-host",
}));
vi.mock(import("~/domains/work/matter/matterQueries"));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: vi.fn(),
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: () => ({ status: "ready", state: emptyDomainProjectionState }),
  useExodusObservationProjection: vi.fn(),
  useExodusPassivePhysicalResource: () => ({
    admission: { status: "ready", state: null },
    hostResources: { status: "ready", state: null },
    telemetry: { status: "ready", state: null },
    waitSummary: selectPhysicalResourceWaitSummary(null, null),
  }),
}));

const host = EnvironmentId.make("feed-host");
const now = "2026-12-14T03:56:00.000Z";
const decodeSubscription = Schema.decodeSync(ObservationSubscription);
const decodeEvent = Schema.decodeSync(ObservationEvent);
const subscription = decodeSubscription({
  subscriptionId: "feed-sub",
  sourceKind: "external.news",
  targetKey: "https://example.com/feed.xml",
  credentialScopeKey: "fixture",
  filterDigest: "all",
  ownerKind: "user_private",
  ownerId: "user",
  projectId: null,
  exclusiveBotId: null,
  schedule: null,
  nextDueAt: null,
  status: "active",
  version: 1,
  createdAt: now,
  updatedAt: now,
});
const { subscriptionId } = subscription;
const event = decodeEvent({
  eventId: "outside-global-window",
  subscriptionId,
  dedupeKey: "feed-event",
  sourceRef: { sourceId: "event-source", revision: 7 },
  occurredAt: now,
  receivedAt: now,
  relayReceivedAt: null,
  summaryTitle: "Private observation event",
  createdAt: now,
  payload: { redacted: true, ownerKind: "user_private" },
});
const state = {
  ...emptyObservationProjectionState,
  subscriptions: { [subscriptionId]: subscription },
};
const replacement = { ...subscription, version: EntityVersion.make(2) };
const replacedState = { ...state, subscriptions: { [subscriptionId]: replacement } };

function showFilteredEvent(projection: typeof state) {
  vi.mocked(useExodusObservationProjection).mockImplementation((_id, input) => ({
    status: "ready",
    error: null,
    state:
      input?.subscriptionId === subscriptionId
        ? { ...projection, events: { [event.eventId]: event } }
        : projection,
  }));
}

function setup() {
  command.mockReset();
  vi.mocked(useEnvironmentScope).mockReturnValue(false);
  vi.mocked(useMatterRead).mockReturnValue({
    data: null,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: false,
    dataUpdatedAt: 0,
    refresh: vi.fn(),
  });
  vi.mocked(useMatterChange).mockReset();
  showFilteredEvent(state);
  const registry = AtomRegistry.make();
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const view = (resource?: ResourceRefOf<"observation">) => (
    <RegistryContext value={registry}>
      <GTProvider locale="en" translations={{ en: {} }}>
        <SpaceStoreContext value={store}>
          <div style={{ width: 640, height: 720 }}>
            {resource ? (
              <ObservationResourceView container="resources" visible resource={resource} />
            ) : (
              <ActivityFeedResourceView
                container="resources"
                visible
                resource={{ kind: "activity-feed", filter: { subscriptionId } }}
              />
            )}
          </div>
        </SpaceStoreContext>
      </GTProvider>
    </RegistryContext>
  );
  return {
    registry,
    store,
    view,
    [Symbol.dispose]() {
      store.dispose();
      registry.dispose();
    },
  };
}

function focusedEvent() {
  const { sourceId, revision } = event.sourceRef;
  const resource = {
    kind: "observation",
    subscriptionId,
    eventId: event.eventId,
    sourceId,
  } as const;
  const exact = { ...resource, sourceRevision: revision };
  const reply = (version: number, subscriptionVersion = subscription.version) => ({
    _tag: "Success",
    value: {
      status: "allowed",
      route: {
        resource,
        sourceId,
        revision: version,
        observationEvent: {
          eventId: event.eventId,
          subscriptionVersion,
          summaryTitle: event.summaryTitle,
          occurredAt: now,
        },
      },
    },
  });

  return { exact, revision, reply };
}

it("opens the exact filtered feed fact absent from global events without paging through history", async () => {
  using scope = setup();
  const { exact, revision, reply } = focusedEvent();
  command.mockResolvedValueOnce(reply(8)).mockResolvedValueOnce(reply(7));
  using open = vi.spyOn(scope.store, "openResourceInTemporaryLayer");
  await using screen = await render(scope.view());
  await screen.getByRole("button", { name: "Inspect", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(open).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => open.mock.calls.length).toBe(1);
  expect(open).toHaveBeenCalledWith(exact, { container: "resources" });
  expect(command.mock.calls.map((call) => call[2])).toEqual(
    Array.from({ length: 2 }, () => ({
      environmentId: host,
      input: { target: exact, includeObservationEvent: true },
    })),
  );
  const opened = open.mock.calls[0]![0];
  if (opened.kind !== "observation") throw new Error("Expected an observation");
  const detail = () => scope.view(opened);
  await screen.rerender(detail());
  const title = screen.getByText("Focused event: Private observation event");
  await expect.element(title).toBeVisible();
  for (const status of ["loading", "syncing", "error"] as const) {
    vi.mocked(useExodusObservationProjection).mockReturnValue({ status, state, error: null });
    await screen.rerender(detail());
    await expect.element(title).not.toBeInTheDocument();
    await expect
      .element(
        screen.getByText(
          status === "loading" ? "Loading…" : status === "syncing" ? "Syncing…" : "Read failed",
        ),
      )
      .toBeVisible();
  }
  vi.mocked(useExodusObservationProjection).mockReturnValue({
    status: "ready",
    state,
    error: null,
  });
  await screen.rerender(detail());
  await expect.element(title).toBeVisible();
  expect(command).toHaveBeenCalledTimes(2);

  showFilteredEvent(replacedState);
  await screen.rerender(detail());
  await expect.element(title).not.toBeInTheDocument();
  await expect.element(screen.getByText("Unavailable")).toBeVisible();
  await expect.poll(() => scope.registry.get(observationFocusReceipts).size).toBe(0);
  expect(command).toHaveBeenCalledTimes(2);

  command.mockResolvedValueOnce(reply(revision, replacement.version));
  await screen.rerender(scope.view());
  await screen.getByRole("button", { name: "Inspect", exact: true }).click();
  await expect.poll(() => open.mock.calls.length).toBe(2);
  await screen.rerender(detail());
  await expect.element(title).toBeVisible();
  expect(command).toHaveBeenCalledTimes(3);
});

function mockMatterConflict() {
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(useMatterRead).mockImplementation((_id, input) => ({
    data:
      input?.action === "list"
        ? {
            kind: "list",
            items: [
              {
                matterId: "A",
                title: "Matter A",
                version: 1,
                status: "active",
                updatedAt: now,
                questions: [],
                outputs: [],
              },
            ],
          }
        : input?.action === "evidenceMatters"
          ? { kind: "evidenceMatters", items: [{ matterId: "B", title: "Matter B", version: 1 }] }
          : null,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: input !== null,
    dataUpdatedAt: 0,
    refresh: vi.fn(),
  }));
  const change = vi.fn<ReturnType<typeof useMatterChange>>();
  vi.mocked(useMatterChange).mockImplementation((_id, fail) =>
    change.mockImplementation(async () => {
      fail?.("version_conflict");
      return null;
    }),
  );
  return change;
}

it("retains the selected matter and conflict only while the exact feed receipt is current", async () => {
  using scope = setup();
  const { exact, revision, reply } = focusedEvent();
  command.mockResolvedValueOnce(reply(revision));
  using open = vi.spyOn(scope.store, "openResourceInTemporaryLayer");
  await using screen = await render(scope.view());
  await screen.getByRole("button", { name: "Inspect", exact: true }).click();
  await expect.poll(() => open.mock.calls.length).toBe(1);
  const detail = () => scope.view(exact);
  const change = mockMatterConflict();
  await screen.rerender(detail());
  const title = screen.getByText("Focused event: Private observation event");
  await expect.element(title).toBeVisible();
  const related = screen.getByRole("button", { name: "Matter B" });
  await expect.element(related).toBeVisible();
  await screen.getByRole("button", { name: "Link to a matter" }).click();
  await screen.getByText("Add to an existing matter").click();
  await screen.getByRole("button", { name: "Matter A" }).click();
  const confirm = screen.getByRole("button", { name: "Confirm link" });
  await expect.element(confirm).toBeEnabled();
  vi.mocked(useMatterRead).mockClear();
  for (const status of ["syncing", "error"] as const) {
    vi.mocked(useExodusObservationProjection).mockReturnValue({
      status,
      state: status === "syncing" ? emptyObservationProjectionState : state,
      error: null,
    });
    await screen.rerender(detail());
    await expect.element(title).not.toBeInTheDocument();
    await expect.element(related).not.toBeInTheDocument();
    await expect.element(confirm).not.toBeInTheDocument();
  }
  expect(vi.mocked(useMatterRead).mock.calls.every(([, input]) => input === null)).toBe(true);
  expect(change).not.toHaveBeenCalled();
  showFilteredEvent(state);
  await screen.rerender(detail());
  await expect.element(title).toBeVisible();
  await expect.element(confirm).toBeEnabled();
  await confirm.click();
  expect(change).toHaveBeenCalledWith(expect.objectContaining({ matterId: "A" }));
  const conflict = screen.getByText(
    "This matter changed. Review the latest selection and confirm again.",
  );
  await expect.element(conflict).toBeVisible();
  vi.mocked(useExodusObservationProjection).mockReturnValue({
    status: "error",
    state,
    error: null,
  });
  await screen.rerender(detail());
  await expect.element(conflict).not.toBeInTheDocument();
  showFilteredEvent(state);
  await screen.rerender(detail());
  await expect.element(conflict).toBeVisible();
  await expect.element(confirm).toBeEnabled();
  expect(change).toHaveBeenCalledTimes(1);

  showFilteredEvent(replacedState);
  await screen.rerender(detail());
  await expect.element(title).not.toBeInTheDocument();
  await expect.element(screen.getByText("Unavailable")).toBeVisible();
  await expect.element(confirm).not.toBeInTheDocument();
  await expect.element(related).not.toBeInTheDocument();
  await expect.poll(() => scope.registry.get(observationFocusReceipts).size).toBe(0);
});

it("resumes the second Feed page, selection and conflict after temporary projection gaps", async () => {
  using scope = setup();
  const change = mockMatterConflict();
  const reads: Array<string | undefined> = [];
  command.mockImplementation(async (_registry, _command, { input }) => {
    if (input.kind !== "events") return { _tag: "Success", value: { sources: [] } };
    reads.push(input.after);
    const items = input.after ? [event] : [{ ...event, summaryTitle: "First page" }];
    return {
      _tag: "Success",
      value: { kind: "events", items, nextCursor: input.after ? null : "cursor" },
    };
  });
  const history = () => scope.view({ kind: "observation", subscriptionId });
  await using screen = await render(history());
  await expect.element(screen.getByText("First page")).toBeVisible();
  await screen.getByRole("button", { name: "Next page" }).click();
  const title = screen.getByText(event.summaryTitle);
  await expect.element(title).toBeVisible();
  await screen.getByRole("button", { name: "Related matters" }).click();
  await screen.getByRole("button", { name: "Link to a matter" }).click();
  await screen.getByText("Add to an existing matter").click();
  await screen.getByRole("button", { name: "Matter A" }).click();
  const confirm = screen.getByRole("button", { name: "Confirm link" });
  const related = screen.getByRole("button", { name: "Matter B" });
  const previous = screen.getByRole("button", { name: "Previous page" });
  const conflict = screen.getByText(
    "This matter changed. Review the latest selection and confirm again.",
  );
  for (const status of ["syncing", "error"] as const) {
    await expect.element(related).toBeVisible();
    await expect.element(confirm).toBeEnabled();
    vi.mocked(useMatterRead).mockClear();
    command.mockClear();
    vi.mocked(useExodusObservationProjection).mockReturnValue({
      status,
      state: status === "syncing" ? emptyObservationProjectionState : state,
      error: null,
    });
    await screen.rerender(history());
    await expect.element(title).not.toBeInTheDocument();
    await expect.element(related).not.toBeInTheDocument();
    await expect.element(confirm).not.toBeInTheDocument();
    await expect.element(conflict).not.toBeInTheDocument();
    await expect.element(previous).toBeDisabled();
    expect(command).not.toHaveBeenCalled();
    expect(vi.mocked(useMatterRead).mock.calls.every(([, input]) => input === null)).toBe(true);

    showFilteredEvent(state);
    await screen.rerender(history());
    await expect.element(title).toBeVisible();
    await expect.element(previous).toBeEnabled();
    await expect.element(confirm).toBeEnabled();
    if (status === "syncing") {
      expect(change).not.toHaveBeenCalled();
      await confirm.click();
      expect(change).toHaveBeenCalledWith(expect.objectContaining({ matterId: "A" }));
    }
    await expect.element(conflict).toBeVisible();
  }
  expect(change).toHaveBeenCalledTimes(1);
  expect(reads).toEqual([undefined, "cursor", "cursor", "cursor"]);
  showFilteredEvent(replacedState);
  await screen.rerender(history());
  await expect.element(screen.getByText("First page")).toBeVisible();
  await expect.element(previous).toBeDisabled();
  await expect.element(confirm).not.toBeInTheDocument();
  await expect.element(conflict).not.toBeInTheDocument();
});

it.each(["host", "generation", "feed version", "revocation"])(
  "starts at the first history page after %s changes",
  async (change) => {
    using scope = setup();
    const reads: Array<{ environmentId: string; input: { after?: string } }> = [];
    const resume = Promise.withResolvers<void>();
    command.mockImplementation(async (_registry, _command, request) => {
      if (request.input.kind !== "events") return { _tag: "Success", value: { sources: [] } };
      reads.push(request);
      if (reads.length === 3) await resume.promise;
      const summaryTitle = request.input.after ? "Old second page" : "First page";
      return {
        _tag: "Success",
        value: { kind: "events", items: [{ ...event, summaryTitle }], nextCursor: "cursor" },
      };
    });
    const history = () => scope.view({ kind: "observation", subscriptionId });
    await using screen = await render(history());
    await expect.element(screen.getByText("First page")).toBeVisible();
    await screen.getByRole("button", { name: "Next page" }).click();
    const old = screen.getByText("Old second page");
    await expect.element(old).toBeVisible();
    if (change === "host") {
      const primary = primaryEnvironmentIdAtom as ReturnType<
        typeof Atom.make<EnvironmentId | null>
      >;
      await act(() => scope.registry.set(primary, EnvironmentId.make("other-host")));
    } else if (change === "generation") {
      const generation = environmentSessionGenerationAtom(
        connectionAtomRuntime,
        host,
      ) as ReturnType<typeof Atom.make<number>>;
      await act(() => scope.registry.set(generation, 2));
    } else if (change === "feed version") {
      vi.mocked(useExodusObservationProjection).mockReturnValue({
        status: "ready",
        state: replacedState,
        error: null,
      });
      await screen.rerender(history());
    } else {
      vi.mocked(useExodusObservationProjection).mockReturnValue({
        status: "ready",
        error: null,
        state: {
          ...state,
          subscriptions: { [subscriptionId]: { ...subscription, status: "revoked" } },
        },
      });
      await screen.rerender(history());
      await expect.element(old).not.toBeInTheDocument();
      vi.mocked(useExodusObservationProjection).mockReturnValue({
        status: "ready",
        state,
        error: null,
      });
      await screen.rerender(history());
    }
    await expect.element(screen.getByText("Loading fact history.")).toBeVisible();
    await expect.element(old).not.toBeInTheDocument();
    resume.resolve();
    await expect.element(screen.getByText("First page")).toBeVisible();
    expect(reads.map(({ input }) => input.after)).toEqual([undefined, "cursor", undefined]);
    expect(reads[2]!.environmentId).toBe(change === "host" ? "other-host" : host);
  },
);
