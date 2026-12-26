import {
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  emptyDomainProjectionState,
  grantKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  BotId,
  EntityVersion,
  EnvironmentId,
  ProjectId,
  RequestId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  registry: null as AtomRegistry.AtomRegistry | null,
  primaryEnvironmentId: null as EnvironmentId | null,
  rawDispatch: vi.fn(),
  observedAtoms: [] as Atom.Atom<unknown>[],
  domainAtom: null as Atom.Writable<AsyncResult.AsyncResult<DomainProjectionState>> | null,
  observationAtom: null as Atom.Writable<
    AsyncResult.AsyncResult<ObservationProjectionState>
  > | null,
}));

vi.mock("@exodus/client-runtime/protocol/projection", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@exodus/client-runtime/protocol/projection")>();
  const { AsyncResult: AR, Atom: A } = await import("effect/reactivity");
  const domainAtom = A.make<AsyncResult.AsyncResult<DomainProjectionState>>(
    AR.initial<DomainProjectionState, never>(true),
  );
  const observationAtom = A.make<AsyncResult.AsyncResult<ObservationProjectionState>>(
    AR.initial<ObservationProjectionState, never>(true),
  );
  testState.domainAtom = domainAtom;
  testState.observationAtom = observationAtom;
  return {
    ...actual,
    getExodusEnvironmentStreams: (
      ...args: Parameters<typeof actual.getExodusEnvironmentStreams>
    ) => {
      const real = actual.getExodusEnvironmentStreams(...args);
      return {
        ...real,
        domainProjection: () => domainAtom,
        observationProjection: () => observationAtom,
      };
    },
  };
});

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: (atom: Atom.Atom<unknown>) => {
    if (!testState.registry) throw new Error("Missing test registry");
    testState.observedAtoms.push(atom);
    return testState.registry.get(atom);
  },
}));

vi.mock("~/environments/environments", () => ({
  usePrimaryEnvironmentId: () => testState.primaryEnvironmentId,
}));

vi.mock("~/environments/entities", () => ({
  useProjects: () => [],
}));

vi.mock("~/rpc/atomHooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/rpc/atomHooks")>();
  return {
    ...actual,
    useAtomCommand: () => testState.rawDispatch,
  };
});

import {
  useConnectedAutomationRuntime,
  type ConnectedAutomationRuntime,
} from "~/domains/work/automation/connected/useAutomationRuntime";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const ENV_ID = EnvironmentId.make("env-automation-runtime");
const BOT_ID = BotId.make("bot-watcher");
const PROJECT_ID = ProjectId.make("proj-watched");
const T0 = "2026-12-26T00:00:00.000Z";

function makeDomainState(grantStatus: "active" | "revoked"): DomainProjectionState {
  return {
    ...emptyDomainProjectionState,
    cursor: ProjectionCursor.make({ streamId: "dom-1", sequence: 1 }),
    bots: {
      [BOT_ID]: {
        botId: BOT_ID,
        name: "Watcher",
        avatar: null,
        identityColor: "sage",
        defaultModel: null,
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: true,
        version: EntityVersion.make(1),
        createdAt: T0,
        updatedAt: T0,
      },
    },
    grants: {
      [grantKey(BOT_ID, PROJECT_ID)]: {
        botId: BOT_ID,
        projectId: PROJECT_ID,
        status: grantStatus,
        revision: Revision.make(grantStatus === "active" ? 1 : 2),
        createdAt: T0,
        updatedAt: T0,
      },
    },
  };
}

function makeObservationState(): ObservationProjectionState {
  return {
    ...emptyObservationProjectionState,
    cursor: ProjectionCursor.make({ streamId: "obs-1", sequence: 1 }),
  };
}

function readRuntime(): ConnectedAutomationRuntime {
  let captured: ConnectedAutomationRuntime | undefined;
  testState.observedAtoms = [];
  function Probe() {
    captured = useConnectedAutomationRuntime({});
    return null;
  }
  renderToStaticMarkup(
    createElement(GTProvider, { locale: "en", translations: { en: {} } }, createElement(Probe)),
  );
  if (!captured) throw new Error("Expected runtime capture");
  return captured;
}

describe("useConnectedAutomationRuntime", () => {
  beforeEach(() => {
    testState.primaryEnvironmentId = ENV_ID;
    testState.rawDispatch.mockReset();
    testState.rawDispatch.mockResolvedValue({ _tag: "Success", value: { ok: true } });
    testState.registry = AtomRegistry.make();
  });

  afterEach(() => {
    testState.registry?.dispose();
    testState.registry = null;
  });

  it("refreshes subscribed consumers when only project grants change, including revocation", () => {
    const registry = testState.registry!;
    const domainAtom = testState.domainAtom!;
    const observationAtom = testState.observationAtom!;
    const initialDomain = makeDomainState("active");
    const initialObservation = makeObservationState();

    registry.set(domainAtom, AsyncResult.success(initialDomain, { timestamp: 1_000 }));
    registry.set(observationAtom, AsyncResult.success(initialObservation, { timestamp: 1_000 }));

    const before = readRuntime();
    const [domainSliceAtom] = testState.observedAtoms;
    if (!domainSliceAtom) throw new Error("Expected domain slice atom");
    const notifications: unknown[] = [];
    const cancel = registry.subscribe(domainSliceAtom, (value) => {
      notifications.push(value);
    });

    try {
      expect(before.liveStatus).toBe("ready");
      expect(before.domainState.grants[grantKey(BOT_ID, PROJECT_ID)]?.status).toBe("active");

      // Mutate ONLY grants while keeping bots, rooms, conversations, and automationReports identical.
      const grantOnlyRevoked: DomainProjectionState = {
        ...initialDomain,
        cursor: ProjectionCursor.make({ streamId: "dom-1", sequence: 2 }),
        grants: {
          [grantKey(BOT_ID, PROJECT_ID)]: {
            ...initialDomain.grants[grantKey(BOT_ID, PROJECT_ID)]!,
            status: "revoked",
            revision: Revision.make(2),
          },
        },
      };
      registry.set(domainAtom, AsyncResult.success(grantOnlyRevoked, { timestamp: 1_100 }));

      expect(notifications).toHaveLength(1);
      const afterRevoke = readRuntime();
      expect(afterRevoke.liveStatus).toBe("ready");
      expect(afterRevoke.domainState.grants[grantKey(BOT_ID, PROJECT_ID)]?.status).toBe("revoked");
    } finally {
      cancel();
    }
  });

  it("retains old state as syncing and blocks version-dependent commands during disconnect replay until caught up", async () => {
    const registry = testState.registry!;
    const domainAtom = testState.domainAtom!;
    const observationAtom = testState.observationAtom!;
    const initialDomain = makeDomainState("active");
    const initialObservation = makeObservationState();

    registry.set(domainAtom, AsyncResult.success(initialDomain, { timestamp: 1_000 }));
    registry.set(observationAtom, AsyncResult.success(initialObservation, { timestamp: 1_000 }));

    const envelope = {
      requestId: RequestId.make("req-sync-check"),
      expectedVersion: null,
      command: "automation.putGrant",
      payload: {},
    } as unknown as CommandEnvelope;

    // Simulate domain disconnect replay: old bots/grants remain readable, status becomes syncing.
    const replayingDomain: DomainProjectionState = { ...initialDomain, replaying: true };
    registry.set(domainAtom, AsyncResult.success(replayingDomain, { timestamp: 1_100 }));
    const duringDomainReplay = readRuntime();
    expect(duringDomainReplay.liveStatus).toBe("syncing");
    expect(duringDomainReplay.domainState.bots[BOT_ID]?.name).toBe("Watcher");
    expect(duringDomainReplay.domainState.grants[grantKey(BOT_ID, PROJECT_ID)]?.status).toBe(
      "active",
    );
    const blockedDomainResult = await duringDomainReplay.dispatchCommand(envelope);
    expect(blockedDomainResult).toMatchObject({ _tag: "Failure" });
    expect(testState.rawDispatch).not.toHaveBeenCalled();

    // Domain catches up, then observation enters replay: still syncing and blocked.
    registry.set(domainAtom, AsyncResult.success(initialDomain, { timestamp: 1_200 }));
    registry.set(
      observationAtom,
      AsyncResult.success({ ...initialObservation, replaying: true }, { timestamp: 1_200 }),
    );
    const duringObservationReplay = readRuntime();
    expect(duringObservationReplay.liveStatus).toBe("syncing");
    const blockedObservationResult = await duringObservationReplay.dispatchCommand(envelope);
    expect(blockedObservationResult).toMatchObject({ _tag: "Failure" });
    expect(testState.rawDispatch).not.toHaveBeenCalled();

    // Once both catch up, liveStatus returns to ready and dispatch proceeds.
    registry.set(observationAtom, AsyncResult.success(initialObservation, { timestamp: 1_300 }));
    const synced = readRuntime();
    expect(synced.liveStatus).toBe("ready");
    await synced.dispatchCommand(envelope);
    expect(testState.rawDispatch).toHaveBeenCalledTimes(1);
  });
});
