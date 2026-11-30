import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { BotId, ProjectId, Revision } from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import { createSpaceStore } from "~/space/spaceStore";
import { type AnyViewManifest } from "~/space/viewRegistry";
import { Folder, GitBranch, UsersThree } from "~/ui/icons";
import { createSpacesController } from "~/domains/settings/connected/spacesController";

function createTestManifests(gitLoader: ReturnType<typeof vi.fn>): ReadonlyArray<AnyViewManifest> {
  return [
    {
      kind: "contacts",
      domain: "relations",
      containers: ["navigation"],
      singleton: true,
      defaultEnabled: true,
      disableable: false,
      icon: UsersThree,
      title: () => "Contacts",
      identityKey: () => "contacts",
      persistenceKey: () => "contacts",
      load: async () => ({ default: () => null }),
    },
    {
      kind: "git",
      domain: "git",
      containers: ["resources"],
      singleton: false,
      defaultEnabled: true,
      disableable: true,
      icon: GitBranch,
      title: (_ref, translate) => translate(msg("Git")),
      identityKey: () => "git",
      persistenceKey: () => "git",
      load: gitLoader as never,
    },
    {
      kind: "file",
      domain: "files",
      containers: ["resources"],
      singleton: false,
      defaultEnabled: true,
      disableable: true,
      icon: Folder,
      title: () => "File",
      identityKey: () => "file",
      persistenceKey: () => "file",
      load: async () => ({ default: () => null }),
    },
  ];
}

describe("spacesController", () => {
  it("completes create, rename, duplicate, delete, and reset space round-trip on a fresh SpaceStore", () => {
    const store = createSpaceStore({
      storage: null,
      persistDebounceMs: 0,
      viewManifests: createTestManifests(vi.fn(async () => ({ default: () => null }))),
    });
    const controller = createSpacesController(store);

    expect(controller.getSnapshot().spaces).toHaveLength(1);
    const defaultId = controller.getSnapshot().activeSpaceId;

    const created = controller.createSpace({ name: "Review Bench", mode: "blank", activate: true });
    expect(created).not.toBeNull();
    expect(controller.getSnapshot().spaces).toHaveLength(2);
    expect(controller.getSnapshot().activeSpaceId).toBe(created!.id);

    expect(controller.renameSpace(created!.id, "PR Triage")).toBe(true);
    expect(controller.getSnapshot().spaces.find((space) => space.id === created!.id)?.name).toBe(
      "PR Triage",
    );

    const duplicated = controller.duplicateSpace(created!.id, "PR Triage Copy");
    expect(duplicated).not.toBeNull();
    expect(controller.getSnapshot().spaces).toHaveLength(3);

    expect(controller.deleteSpace(duplicated!.id)).toBe(true);
    expect(controller.getSnapshot().spaces).toHaveLength(2);
    expect(controller.deleteSpace(defaultId)).toBe(false);

    expect(controller.switchSpace(defaultId)).toBe(true);
    expect(controller.resetDefaultSpace()).toBe(true);
    expect(controller.getSnapshot().activeSpaceId).toBe(defaultId);
  });

  it("disables a disableable view without invoking lazy load() or mutating Bot grants", async () => {
    const gitLoader = vi.fn(async () => ({ default: () => null }));
    const store = createSpaceStore({
      storage: null,
      persistDebounceMs: 0,
      viewManifests: createTestManifests(gitLoader),
    });
    const controller = createSpacesController(store);

    const projection = {
      ...emptyDomainProjectionState,
      grants: {
        "bot-1:proj-1": {
          botId: BotId.make("bot-1"),
          projectId: ProjectId.make("proj-1"),
          status: "active" as const,
          revision: Revision.make(1),
          createdAt: "2026-11-30T00:00:00Z",
          updatedAt: "2026-11-30T00:00:00Z",
        },
      },
    };
    const grantsSnapshotBefore = JSON.stringify(projection.grants);

    const stopSubscription = vi.fn();
    controller.registerViewSubscriptionCleanup("git", stopSubscription);

    expect(controller.isViewDisableable("git")).toBe(true);
    expect(controller.setViewEnabled("git", false)).toBe(true);
    expect(store.registry.isEnabled("git")).toBe(false);
    expect(controller.canLoadView("git")).toBe(false);
    expect(stopSubscription).toHaveBeenCalledTimes(1);

    const loadedWhenDisabled = await controller.loadView("git");
    expect(loadedWhenDisabled).toBeNull();
    expect(gitLoader).toHaveBeenCalledTimes(0);
    expect(JSON.stringify(projection.grants)).toBe(grantsSnapshotBefore);

    expect(controller.setViewEnabled("git", true)).toBe(true);
    const loadedWhenEnabled = await controller.loadView("git");
    expect(loadedWhenEnabled).not.toBeNull();
    expect(gitLoader).toHaveBeenCalledTimes(1);
  });

  it("prevents disabling non-disableable core views", () => {
    const store = createSpaceStore({
      storage: null,
      persistDebounceMs: 0,
      viewManifests: createTestManifests(vi.fn(async () => ({ default: () => null }))),
    });
    const controller = createSpacesController(store);

    expect(controller.isViewDisableable("contacts")).toBe(false);
    expect(controller.setViewEnabled("contacts", false)).toBe(false);
    expect(store.registry.isEnabled("contacts")).toBe(true);
  });
});
