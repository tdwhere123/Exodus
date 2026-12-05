import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../../../src/platform/identity/ServerEnvironmentTag.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import * as SpaceLayoutStore from "../../../src/host/settings/spaceLayout.ts";
import { resourcePanes } from "~/space/spaceLayout";
import {
  createSpaceStore,
  type SpaceLayoutServerPort,
  type SpaceStore,
} from "~/space/spaceStore";

const environment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(EnvironmentId.make("env-space-windows")),
  getDescriptor: Effect.die("unused"),
});

const persistence = Layer.mergeAll(SqlitePersistence.layerMemory, environment).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

const fileRef = {
  kind: "file" as const,
  projectId: "proj-windows" as ProjectId,
  path: "README.md",
};

const notesRef = {
  kind: "file" as const,
  projectId: "proj-windows" as ProjectId,
  path: "NOTES.md",
};

function hasFile(store: SpaceStore, path = "README.md"): boolean {
  return resourcePanes(store.getSnapshot().activeSpace.saved.resources).some((pane) =>
    pane.views.some((view) => view.resource.kind === "file" && view.resource.path === path),
  );
}

it.effect("keeps both windows' edits on one layout service when their saves conflict", () =>
  Effect.gen(function* () {
    const layouts = yield* SpaceLayoutStore.SpaceLayoutStore;
    // The space store's port is promise-shaped. Run those calls on this test's
    // own services so both windows share one real SpaceLayoutStore.
    // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- Bridge the promise port to the scoped SpaceLayoutStore under test.
    const run = Effect.runPromiseWith(yield* Effect.context());
    // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- The port's unsubscribe interrupts a live subscription fiber.
    const fork = Effect.runForkWith(yield* Effect.context());
    const connect = (): SpaceLayoutServerPort => ({
      read: () => run(layouts.read()),
      put: (input) =>
        run(
          layouts.put(input).pipe(
            Effect.map((document) => ({ status: "ok" as const, document })),
            Effect.catchTags({
              SpaceLayoutConflictError: (error) =>
                Effect.succeed({ status: "conflict" as const, latest: error.latest }),
            }),
          ),
        ),
      subscribe: (onDocument) => {
        const fiber = fork(
          Stream.runForEach(layouts.subscribe(), (document) =>
            Effect.sync(() => onDocument(document)),
          ).pipe(Effect.scoped),
        );
        return () => {
          void run(Fiber.interrupt(fiber));
        };
      },
    });

    const storageA = memoryStorage();
    const storageB = memoryStorage();
    const storeA = createSpaceStore({ storage: storageA, persistDebounceMs: 0 });
    const storeB = createSpaceStore({ storage: storageB, persistDebounceMs: 0 });
    const detachA = storeA.attachServer(connect());
    const detachB = storeB.attachServer(connect());
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        detachA();
        detachB();
        storeA.dispose();
        storeB.dispose();
      }),
    );

    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            run(layouts.read()).then(
              (saved) =>
                saved.revision >= 1 &&
                storeA.getSnapshot().activeSpace.saved.navigation.expanded ===
                  storeB.getSnapshot().activeSpace.saved.navigation.expanded &&
                !hasFile(storeA) &&
                !hasFile(storeB),
            ),
          { timeout: 8_000 },
        )
        .toBe(true),
    );
    yield* Effect.promise(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const expandedBefore = storeA.getSnapshot().activeSpace.saved.navigation.expanded;
    storeA.toggleNavigationExpanded();
    expect(storeB.addViewToResources(fileRef)).toBe(true);

    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            storeA.getSnapshot().activeSpace.saved.navigation.expanded !== expandedBefore &&
            storeB.getSnapshot().activeSpace.saved.navigation.expanded !== expandedBefore &&
            hasFile(storeA) &&
            hasFile(storeB),
          { timeout: 8_000 },
        )
        .toBe(true),
    );

    const server = yield* layouts.read();
    const serverJson = JSON.stringify(server.layout);
    expect(serverJson).toContain("README.md");
    expect(serverJson).toContain(`"expanded":${String(!expandedBefore)}`);

    storeA.flushPersistence();
    storeB.flushPersistence();
    const reopenedA = createSpaceStore({ storage: storageA, persistDebounceMs: 0 });
    const reopenedB = createSpaceStore({ storage: storageB, persistDebounceMs: 0 });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        reopenedA.dispose();
        reopenedB.dispose();
      }),
    );
    expect(reopenedA.getSnapshot().activeSpace.saved.navigation.expanded).toBe(!expandedBefore);
    expect(reopenedB.getSnapshot().activeSpace.saved.navigation.expanded).toBe(!expandedBefore);
    expect(hasFile(reopenedA)).toBe(true);
    expect(hasFile(reopenedB)).toBe(true);
  }).pipe(Effect.provide(SpaceLayoutStore.layer), Effect.provide(persistence)),
);

it.effect("keeps a same-area conflict unsaved when a later edit would overwrite it", () =>
  Effect.gen(function* () {
    const layouts = yield* SpaceLayoutStore.SpaceLayoutStore;
    // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- Bridge the promise port to the scoped SpaceLayoutStore under test.
    const run = Effect.runPromiseWith(yield* Effect.context());
    // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- The port's unsubscribe interrupts a live subscription fiber.
    const fork = Effect.runForkWith(yield* Effect.context());
    const connect = (): SpaceLayoutServerPort => ({
      read: () => run(layouts.read()),
      put: (input) =>
        run(
          layouts.put(input).pipe(
            Effect.map((document) => ({ status: "ok" as const, document })),
            Effect.catchTags({
              SpaceLayoutConflictError: (error) =>
                Effect.succeed({ status: "conflict" as const, latest: error.latest }),
            }),
          ),
        ),
      subscribe: (onDocument) => {
        const fiber = fork(
          Stream.runForEach(layouts.subscribe(), (document) =>
            Effect.sync(() => onDocument(document)),
          ).pipe(Effect.scoped),
        );
        return () => {
          void run(Fiber.interrupt(fiber));
        };
      },
    });

    const storageA = memoryStorage();
    const storageB = memoryStorage();
    const storeA = createSpaceStore({ storage: storageA, persistDebounceMs: 0 });
    const storeB = createSpaceStore({ storage: storageB, persistDebounceMs: 0 });
    const detachA = storeA.attachServer(connect());
    const detachB = storeB.attachServer(connect());
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        detachA();
        detachB();
        storeA.dispose();
        storeB.dispose();
      }),
    );

    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            run(layouts.read()).then(
              (saved) =>
                saved.revision >= 1 &&
                !hasFile(storeA, "README.md") &&
                !hasFile(storeB, "NOTES.md"),
            ),
          { timeout: 8_000 },
        )
        .toBe(true),
    );
    yield* Effect.promise(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const expandedBefore = storeA.getSnapshot().activeSpace.saved.navigation.expanded;
    expect(storeA.addViewToResources(fileRef)).toBe(true);
    expect(storeB.addViewToResources(notesRef)).toBe(true);

    const conflicted = () => {
      const conflictA = storeA.getSnapshot().layoutConflict;
      const conflictB = storeB.getSnapshot().layoutConflict;
      if (conflictA && !conflictB) return { loser: storeA, winner: storeB, storage: storageA };
      if (conflictB && !conflictA) return { loser: storeB, winner: storeA, storage: storageB };
      return null;
    };
    yield* Effect.promise(() =>
      expect.poll(() => conflicted() !== null, { timeout: 8_000 }).toBe(true),
    );
    const sides = conflicted();
    if (!sides) return yield* Effect.die("the same-area conflict was not surfaced");
    const { loser, winner, storage } = sides;
    const savedPath = hasFile(winner, "README.md") ? "README.md" : "NOTES.md";
    const unsavedPath = savedPath === "README.md" ? "NOTES.md" : "README.md";

    loser.toggleNavigationExpanded();
    yield* Effect.promise(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const server = yield* layouts.read();
    const serverJson = JSON.stringify(server.layout);
    expect(serverJson).toContain(savedPath);
    expect(serverJson).not.toContain(unsavedPath);
    expect(serverJson).toContain(`"expanded":${String(expandedBefore)}`);
    expect(loser.getSnapshot().layoutConflict).not.toBeNull();
    expect(winner.getSnapshot().layoutConflict).toBeNull();
    expect(hasFile(loser, unsavedPath)).toBe(true);
    expect(loser.getSnapshot().activeSpace.saved.navigation.expanded).toBe(!expandedBefore);

    loser.flushPersistence();
    const reopened = createSpaceStore({ storage, persistDebounceMs: 0 });
    yield* Effect.addFinalizer(() => Effect.sync(() => reopened.dispose()));
    const reopenedConflict = reopened.getSnapshot().layoutConflict;
    const remoteSaved = reopenedConflict?.remote.spaces.find((space) => space.isDefault)?.saved;
    expect(reopenedConflict?.revision).toBe(server.revision);
    expect(remoteSaved?.navigation.expanded).toBe(expandedBefore);
    expect(JSON.stringify(remoteSaved)).toContain(savedPath);
    expect(JSON.stringify(remoteSaved)).not.toContain(unsavedPath);
    expect(hasFile(reopened, unsavedPath)).toBe(true);
    expect(reopened.getSnapshot().activeSpace.saved.navigation.expanded).toBe(!expandedBefore);
    expect(JSON.stringify(reopened.getSnapshot().activeSpace.saved)).not.toBe(JSON.stringify(remoteSaved));

    const detachReopened = reopened.attachServer(connect());
    yield* Effect.addFinalizer(() => Effect.sync(() => detachReopened()));
    yield* Effect.promise(() =>
      expect
        .poll(() => {
          const snap = reopened.getSnapshot();
          const remote = snap.layoutConflict?.remote.spaces.find((space) => space.isDefault)?.saved;
          const remoteJson = JSON.stringify(remote);
          return (
            snap.layoutSync === "conflict" &&
            snap.layoutConflict?.revision === server.revision &&
            hasFile(reopened, unsavedPath) &&
            snap.activeSpace.saved.navigation.expanded === !expandedBefore &&
            remote?.navigation.expanded === expandedBefore &&
            remoteJson.includes(savedPath) &&
            !remoteJson.includes(unsavedPath)
          );
        }, { timeout: 8_000 })
        .toBe(true),
    );
    const afterAttach = yield* layouts.read();
    const afterJson = JSON.stringify(afterAttach.layout);
    expect(afterJson).toContain(savedPath);
    expect(afterJson).not.toContain(unsavedPath);
    expect(reopened.getSnapshot().layoutSync).not.toBe("synced");
    expect(hasFile(reopened, unsavedPath)).toBe(true);
    expect(reopened.getSnapshot().activeSpace.saved.navigation.expanded).toBe(!expandedBefore);
  }).pipe(Effect.provide(SpaceLayoutStore.layer), Effect.provide(persistence)),
);
