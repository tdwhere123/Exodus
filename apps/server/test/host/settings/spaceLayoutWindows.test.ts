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
import { DEFAULT_SPACE_ID, resourcePanes, type SpaceLayout } from "~/space/spaceLayout";
import { createSpaceStore, type SpaceLayoutServerPort, type SpaceStore } from "~/space/spaceStore";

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

function layoutHasPath(layout: SpaceLayout | undefined, path: string): boolean {
  if (!layout) return false;
  return resourcePanes(layout.resources).some((pane) =>
    pane.views.some((view) => view.resource.kind === "file" && view.resource.path === path),
  );
}

const persistentSpaceLayout = SpaceLayoutStore.layer.pipe(Layer.provideMerge(persistence));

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

    const copy = storeA.createSpace({ name: "Reading", mode: "current" });
    const extension = {
      environmentId: EnvironmentId.make("env-space-windows"),
      extensionId: "personal.notes",
      sectionId: "document.extract",
    };
    expect(storeA.setExtensionSection(extension, true)).toBe(true);
    storeA.editNavigation({ action: "up", id: "rooms" });
    storeA.editNavigation({ action: "toggleVisible", id: "neighbors" });
    storeA.editNavigation({ action: "toggleExpanded", id: "rooms" });
    const expected = [
      { id: "rooms", visible: true, expanded: false },
      { id: "neighbors", visible: false, expanded: true },
    ];
    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            storeB.getSnapshot().spaces.find((space) => space.id === copy.id)?.saved.navigation
              .sections,
        )
        .toEqual(expected),
    );
    const fresh = createSpaceStore({ storage: null });
    const detach = fresh.attachServer(connect());
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        detach();
        fresh.dispose();
      }),
    );
    yield* Effect.promise(() =>
      expect
        .poll(() => fresh.getSnapshot().spaces.some((space) => space.id === copy.id))
        .toBe(true),
    );
    // Space contents are shared, but choosing a space stays local to each window.
    expect(fresh.getSnapshot().activeSpaceId).toBe(DEFAULT_SPACE_ID);
    expect(storeB.getSnapshot().activeSpaceId).toBe(DEFAULT_SPACE_ID);
    expect(fresh.switchSpace(copy.id)).toBe(true);
    expect(storeB.switchSpace(copy.id)).toBe(true);
    expect(fresh.getSnapshot().effectiveLayout.navigation.sections).toEqual(expected);
    expect(fresh.getSnapshot().effectiveLayout.navigation.extensionSections).toEqual([extension]);
    expect(storeB.getSnapshot().effectiveLayout.navigation.extensionSections).toEqual([extension]);
    expect(
      fresh.getSnapshot().spaces.find((space) => space.id === DEFAULT_SPACE_ID)?.saved.navigation
        .sections,
    ).toBeUndefined();
    expect(
      fresh.getSnapshot().spaces.find((space) => space.id === DEFAULT_SPACE_ID)?.saved.navigation
        .extensionSections,
    ).toBeUndefined();
    expect(hasFile(fresh)).toBe(true);
  }).pipe(Effect.provide(persistentSpaceLayout)),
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
    if (loser === storeA) detachA();
    else detachB();
    winner.toggleNavigationExpanded();
    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            run(layouts.read()).then((saved) => {
              const json = JSON.stringify(saved.layout);
              return (
                json.includes(`"expanded":${String(!expandedBefore)}`) &&
                json.includes(savedPath) &&
                !json.includes(unsavedPath)
              );
            }),
          { timeout: 8_000 },
        )
        .toBe(true),
    );

    const reopened = createSpaceStore({ storage, persistDebounceMs: 0 });
    yield* Effect.addFinalizer(() => Effect.sync(() => reopened.dispose()));
    const persistedRemote = reopened
      .getSnapshot()
      .layoutConflict?.remote.spaces.find((space) => space.isDefault)?.saved;
    expect(persistedRemote?.navigation.expanded).toBe(expandedBefore);
    expect(JSON.stringify(persistedRemote)).toContain(savedPath);
    expect(JSON.stringify(persistedRemote)).not.toContain(unsavedPath);
    expect(hasFile(reopened, unsavedPath)).toBe(true);

    const detachReopened = reopened.attachServer(connect());
    yield* Effect.addFinalizer(() => Effect.sync(() => detachReopened()));
    yield* Effect.promise(() =>
      expect
        .poll(
          () => {
            const remote = reopened
              .getSnapshot()
              .layoutConflict?.remote.spaces.find((space) => space.isDefault)?.saved;
            return (
              remote?.navigation.expanded === !expandedBefore &&
              JSON.stringify(remote).includes(savedPath) &&
              !JSON.stringify(remote).includes(unsavedPath) &&
              hasFile(reopened, unsavedPath)
            );
          },
          { timeout: 8_000 },
        )
        .toBe(true),
    );
    const afterAttach = yield* layouts.read();
    const afterJson = JSON.stringify(afterAttach.layout);
    expect(afterJson).toContain(savedPath);
    expect(afterJson).not.toContain(unsavedPath);
    expect(hasFile(reopened, unsavedPath)).toBe(true);
  }).pipe(Effect.provide(persistentSpaceLayout)),
);

function stageSameAreaConflict(
  run: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>,
  fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>,
  layouts: SpaceLayoutStore.SpaceLayoutStore["Service"],
) {
  let puts = 0;
  const expectedRevisions: number[] = [];
  const connect = (): SpaceLayoutServerPort => ({
    read: () => run(layouts.read()),
    put: (input) => {
      puts += 1;
      expectedRevisions.push(input.expectedRevision);
      return run(
        layouts.put(input).pipe(
          Effect.map((document) => ({ status: "ok" as const, document })),
          Effect.catchTags({
            SpaceLayoutConflictError: (error) =>
              Effect.succeed({ status: "conflict" as const, latest: error.latest }),
          }),
        ),
      );
    },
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
  return {
    connect,
    storageA,
    storageB,
    storeA,
    storeB,
    detachA,
    detachB,
    putCount: () => puts,
    expectedRevisions,
  };
}

it.effect(
  "keeps a local copy of the whole conflict document without writing the shared layout",
  () =>
    Effect.gen(function* () {
      const layouts = yield* SpaceLayoutStore.SpaceLayoutStore;
      // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- Bridge the promise port to the scoped SpaceLayoutStore under test.
      const run = Effect.runPromiseWith(yield* Effect.context());
      // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- The port's unsubscribe interrupts a live subscription fiber.
      const fork = Effect.runForkWith(yield* Effect.context());
      const staged = stageSameAreaConflict(run, fork, layouts);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          staged.detachA();
          staged.detachB();
          staged.storeA.dispose();
          staged.storeB.dispose();
        }),
      );
      const syncedPair = () =>
        staged.storeA.getSnapshot().layoutSync === "synced" &&
        staged.storeB.getSnapshot().layoutSync === "synced";
      yield* Effect.promise(() => expect.poll(() => syncedPair(), { timeout: 8_000 }).toBe(true));
      expect(staged.storeA.createSpace({ name: "Side desk", mode: "blank" }).id).not.toBe(
        DEFAULT_SPACE_ID,
      );
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              syncedPair() &&
              staged.storeA.getSnapshot().spaces.length === 2 &&
              staged.storeB.getSnapshot().spaces.length === 2,
            { timeout: 8_000 },
          )
          .toBe(true),
      );
      const sideId = staged.storeA.getSnapshot().spaces.find((space) => !space.isDefault)?.id;
      if (!sideId) return yield* Effect.die("the second space was not created");
      expect(staged.storeA.switchSpace(DEFAULT_SPACE_ID)).toBe(true);
      expect(staged.storeB.switchSpace(DEFAULT_SPACE_ID)).toBe(true);
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              syncedPair() &&
              staged.storeA.getSnapshot().activeSpaceId === DEFAULT_SPACE_ID &&
              staged.storeB.getSnapshot().activeSpaceId === DEFAULT_SPACE_ID,
            { timeout: 8_000 },
          )
          .toBe(true),
      );
      expect(staged.storeA.switchSpace(sideId)).toBe(true);
      expect(staged.storeB.switchSpace(sideId)).toBe(true);
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              syncedPair() &&
              staged.storeA.getSnapshot().activeSpaceId === sideId &&
              staged.storeB.getSnapshot().activeSpaceId === sideId,
            { timeout: 8_000 },
          )
          .toBe(true),
      );
      expect(staged.storeA.addViewToResources(fileRef)).toBe(true);
      expect(staged.storeB.addViewToResources(notesRef)).toBe(true);
      const conflicted = () => {
        const conflictA = staged.storeA.getSnapshot().layoutConflict;
        const conflictB = staged.storeB.getSnapshot().layoutConflict;
        if (conflictA && !conflictB)
          return { loser: staged.storeA, winner: staged.storeB, storage: staged.storageA };
        if (conflictB && !conflictA)
          return { loser: staged.storeB, winner: staged.storeA, storage: staged.storageB };
        return null;
      };
      yield* Effect.promise(() =>
        expect.poll(() => conflicted() !== null, { timeout: 8_000 }).toBe(true),
      );
      const sides = conflicted();
      if (!sides) return yield* Effect.die("the same-area conflict was not surfaced");
      expect(sides.loser.switchSpace(DEFAULT_SPACE_ID)).toBe(true);
      expect(sides.winner.switchSpace(DEFAULT_SPACE_ID)).toBe(true);
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              sides.loser.getSnapshot().activeSpaceId === DEFAULT_SPACE_ID &&
              sides.winner.getSnapshot().activeSpaceId === DEFAULT_SPACE_ID &&
              sides.winner.getSnapshot().layoutSync === "synced" &&
              sides.loser.getSnapshot().layoutConflict !== null,
            { timeout: 8_000 },
          )
          .toBe(true),
      );
      const sideFile = layoutHasPath(
        sides.loser.getSnapshot().spaces.find((space) => space.id === sideId)?.saved,
        "NOTES.md",
      )
        ? "NOTES.md"
        : "README.md";
      expect(
        layoutHasPath(
          sides.loser.getSnapshot().spaces.find((space) => space.id === sideId)?.saved,
          sideFile,
        ),
      ).toBe(true);
      expect(sides.loser.addViewToResources({ ...notesRef, path: "LOCAL.md" })).toBe(true);
      expect(sides.loser.setViewKindEnabled("diff", false)).toBe(true);
      const winnerActive = sides.winner.getSnapshot().activeSpaceId;
      const sharedBefore = yield* layouts.read();
      const sharedJson = JSON.stringify(sharedBefore.layout);
      const putsBeforeCopy = staged.putCount();
      expect(sides.loser.keepLocalLayout()).toBe(true);
      const recovery = sides.loser.getSnapshot().localRecovery;
      expect(recovery?.activeSpaceId).toBe(DEFAULT_SPACE_ID);
      expect(
        layoutHasPath(recovery?.spaces.find((space) => space.id === sideId)?.saved, sideFile),
      ).toBe(true);
      expect(
        layoutHasPath(recovery?.spaces.find((space) => space.isDefault)?.saved, "LOCAL.md"),
      ).toBe(true);
      expect(recovery?.viewOverrides.diff).toBe(false);
      expect(sides.loser.getSnapshot().activeSpaceId).toBe(DEFAULT_SPACE_ID);
      expect(sides.loser.getSnapshot().layoutConflict).not.toBeNull();
      yield* Effect.promise(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(staged.putCount()).toBe(putsBeforeCopy);
      const sharedAfterCopy = yield* layouts.read();
      expect(sharedAfterCopy.revision).toBe(sharedBefore.revision);
      expect(JSON.stringify(sharedAfterCopy.layout)).toBe(sharedJson);
      expect(JSON.stringify(sharedAfterCopy.layout)).not.toContain("Recovered layout");
      expect(JSON.stringify(sharedAfterCopy.layout)).not.toContain("LOCAL.md");
      expect(sides.winner.getSnapshot().activeSpaceId).toBe(winnerActive);
      expect(JSON.stringify(sides.winner.getSnapshot().spaces)).not.toContain("LOCAL.md");
      sides.loser.flushPersistence();
      const reopened = createSpaceStore({ storage: sides.storage, persistDebounceMs: 0 });
      yield* Effect.addFinalizer(() => Effect.sync(() => reopened.dispose()));
      const reopenedCopy = reopened.getSnapshot().localRecovery;
      expect(reopenedCopy?.activeSpaceId).toBe(DEFAULT_SPACE_ID);
      expect(
        layoutHasPath(reopenedCopy?.spaces.find((space) => space.id === sideId)?.saved, sideFile),
      ).toBe(true);
      expect(
        layoutHasPath(reopenedCopy?.spaces.find((space) => space.isDefault)?.saved, "LOCAL.md"),
      ).toBe(true);
      expect(reopenedCopy?.viewOverrides.diff).toBe(false);
      expect(reopened.getSnapshot().activeSpaceId).toBe(DEFAULT_SPACE_ID);
      expect(reopened.switchSpace(sideId)).toBe(true);
      expect(hasFile(reopened, sideFile)).toBe(true);
      const putsBeforeSaved = staged.putCount();
      expect(sides.loser.chooseSavedLayout()).toBe(true);
      expect(sides.loser.getSnapshot().layoutConflict).toBeNull();
      expect(
        layoutHasPath(
          sides.loser.getSnapshot().spaces.find((space) => space.isDefault)?.saved,
          "LOCAL.md",
        ),
      ).toBe(false);
      expect(sides.loser.getSnapshot().localRecovery?.viewOverrides.diff).toBe(false);
      expect(
        layoutHasPath(
          sides.loser.getSnapshot().localRecovery?.spaces.find((space) => space.id === sideId)
            ?.saved,
          sideFile,
        ),
      ).toBe(true);
      expect(
        layoutHasPath(
          sides.loser.getSnapshot().localRecovery?.spaces.find((space) => space.isDefault)?.saved,
          "LOCAL.md",
        ),
      ).toBe(true);
      yield* Effect.promise(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(staged.putCount()).toBe(putsBeforeSaved);
      const sharedAfterSaved = yield* layouts.read();
      expect(sharedAfterSaved.revision).toBe(sharedBefore.revision);
      expect(JSON.stringify(sharedAfterSaved.layout)).not.toContain("Recovered layout");
      expect(JSON.stringify(sharedAfterSaved.layout)).not.toContain("LOCAL.md");
      expect(sides.winner.getSnapshot().activeSpaceId).toBe(winnerActive);
    }).pipe(Effect.provide(persistentSpaceLayout)),
);

it.effect("replaces the shared layout only after the save succeeds and reopens it", () =>
  Effect.gen(function* () {
    const layouts = yield* SpaceLayoutStore.SpaceLayoutStore;
    // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- Bridge the promise port to the scoped SpaceLayoutStore under test.
    const run = Effect.runPromiseWith(yield* Effect.context());
    // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- The port's unsubscribe interrupts a live subscription fiber.
    const fork = Effect.runForkWith(yield* Effect.context());
    const staged = stageSameAreaConflict(run, fork, layouts);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        staged.detachA();
        staged.detachB();
        staged.storeA.dispose();
        staged.storeB.dispose();
      }),
    );
    yield* Effect.promise(() =>
      expect
        .poll(() => run(layouts.read()).then((saved) => saved.revision >= 1), { timeout: 8_000 })
        .toBe(true),
    );
    yield* Effect.promise(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(staged.storeA.addViewToResources(fileRef)).toBe(true);
    expect(staged.storeB.addViewToResources(notesRef)).toBe(true);
    const conflicted = () => {
      const conflictA = staged.storeA.getSnapshot().layoutConflict;
      const conflictB = staged.storeB.getSnapshot().layoutConflict;
      if (conflictA && !conflictB) return { loser: staged.storeA, storage: staged.storageA };
      if (conflictB && !conflictA) return { loser: staged.storeB, storage: staged.storageB };
      return null;
    };
    yield* Effect.promise(() =>
      expect.poll(() => conflicted() !== null, { timeout: 8_000 }).toBe(true),
    );
    const sides = conflicted();
    if (!sides) return yield* Effect.die("the same-area conflict was not surfaced");
    const unsavedPath = hasFile(sides.loser, "NOTES.md") ? "NOTES.md" : "README.md";
    const seen = sides.loser.getSnapshot().layoutConflict?.revision;
    expect(sides.loser.replaceSharedLayout()).toBe(true);
    expect(sides.loser.getSnapshot().layoutConflict).not.toBeNull();
    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            run(layouts.read()).then((saved) => {
              const json = JSON.stringify(saved.layout);
              return (
                saved.revision > (seen ?? 0) &&
                json.includes(unsavedPath) &&
                sides.loser.getSnapshot().layoutConflict === null &&
                sides.loser.getSnapshot().layoutSync === "synced"
              );
            }),
          { timeout: 8_000 },
        )
        .toBe(true),
    );
    sides.loser.flushPersistence();
    const reopened = createSpaceStore({ storage: sides.storage, persistDebounceMs: 0 });
    yield* Effect.addFinalizer(() => Effect.sync(() => reopened.dispose()));
    expect(reopened.getSnapshot().layoutConflict).toBeNull();
    expect(reopened.getSnapshot().layoutSync).toBe("synced");
    expect(hasFile(reopened, unsavedPath)).toBe(true);
  }).pipe(Effect.provide(persistentSpaceLayout)),
);

it.effect("asks before a restored local copy replaces a newer shared layout", () =>
  Effect.gen(function* () {
    const layouts = yield* SpaceLayoutStore.SpaceLayoutStore;
    // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- Bridge the promise port to the scoped SpaceLayoutStore under test.
    const run = Effect.runPromiseWith(yield* Effect.context());
    // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- The port's unsubscribe interrupts a live subscription fiber.
    const fork = Effect.runForkWith(yield* Effect.context());
    const staged = stageSameAreaConflict(run, fork, layouts);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        staged.detachA();
        staged.detachB();
        staged.storeA.dispose();
        staged.storeB.dispose();
      }),
    );
    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            staged.storeA.getSnapshot().layoutSync === "synced" &&
            staged.storeB.getSnapshot().layoutSync === "synced",
          { timeout: 8_000 },
        )
        .toBe(true),
    );
    expect(staged.storeA.addViewToResources(fileRef)).toBe(true);
    expect(staged.storeB.addViewToResources(notesRef)).toBe(true);
    const conflicted = () => {
      const conflictA = staged.storeA.getSnapshot().layoutConflict;
      const conflictB = staged.storeB.getSnapshot().layoutConflict;
      if (conflictA && !conflictB) return { loser: staged.storeA, winner: staged.storeB };
      if (conflictB && !conflictA) return { loser: staged.storeB, winner: staged.storeA };
      return null;
    };
    yield* Effect.promise(() =>
      expect.poll(() => conflicted() !== null, { timeout: 8_000 }).toBe(true),
    );
    const sides = conflicted();
    if (!sides) return yield* Effect.die("the same-area conflict was not surfaced");
    const localPath = hasFile(sides.loser, "NOTES.md") ? "NOTES.md" : "README.md";
    expect(sides.loser.keepLocalLayout()).toBe(true);
    expect(sides.loser.chooseSavedLayout()).toBe(true);
    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            sides.loser.getSnapshot().layoutConflict === null &&
            sides.loser.getSnapshot().layoutSync === "synced",
          { timeout: 8_000 },
        )
        .toBe(true),
    );
    expect(sides.winner.addViewToResources({ ...notesRef, path: "NEWER.md" })).toBe(true);
    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            hasFile(sides.loser, "NEWER.md") && sides.loser.getSnapshot().layoutSync === "synced",
          { timeout: 8_000 },
        )
        .toBe(true),
    );
    const putsBeforeRestore = staged.putCount();
    expect(sides.loser.openLocalRecovery()).toBe(true);
    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            run(layouts.read()).then((saved) => {
              const remote = JSON.stringify(sides.loser.getSnapshot().layoutConflict?.remote);
              return (
                sides.loser.getSnapshot().layoutConflict?.revision === saved.revision &&
                remote.includes("NEWER.md") &&
                hasFile(sides.loser, localPath) &&
                JSON.stringify(saved.layout).includes("NEWER.md") &&
                !JSON.stringify(saved.layout).includes(localPath)
              );
            }),
          { timeout: 8_000 },
        )
        .toBe(true),
    );
    expect(staged.putCount()).toBe(putsBeforeRestore);
    expect(sides.winner.addViewToResources({ ...notesRef, path: "NEWEST.md" })).toBe(true);
    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            run(layouts.read()).then((saved) => {
              const remote = JSON.stringify(sides.loser.getSnapshot().layoutConflict?.remote);
              return (
                remote.includes("NEWEST.md") &&
                sides.loser.getSnapshot().layoutConflict?.revision === saved.revision &&
                JSON.stringify(saved.layout).includes("NEWEST.md") &&
                !JSON.stringify(saved.layout).includes(localPath)
              );
            }),
          { timeout: 8_000 },
        )
        .toBe(true),
    );
    expect(staged.putCount()).toBe(putsBeforeRestore + 1);
    const confirmed = sides.loser.getSnapshot().layoutConflict?.revision;
    const putsAtConfirm = staged.expectedRevisions.length;
    expect(sides.loser.replaceSharedLayout()).toBe(true);
    yield* Effect.promise(() =>
      expect
        .poll(() => staged.expectedRevisions[putsAtConfirm] === confirmed, { timeout: 8_000 })
        .toBe(true),
    );
    yield* Effect.promise(() =>
      expect
        .poll(
          () =>
            run(layouts.read()).then((saved) => {
              const json = JSON.stringify(saved.layout);
              return (
                saved.revision > (confirmed ?? 0) &&
                json.includes(localPath) &&
                sides.loser.getSnapshot().layoutConflict === null
              );
            }),
          { timeout: 8_000 },
        )
        .toBe(true),
    );
  }).pipe(Effect.provide(persistentSpaceLayout)),
);
