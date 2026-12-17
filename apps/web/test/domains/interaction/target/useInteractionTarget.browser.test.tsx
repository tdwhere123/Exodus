import { EnvironmentId, ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { useSyncExternalStore } from "react";
import { expect, it } from "vite-plus/test";

import { act, render } from "../../../render";
import { createSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { defineViewManifest } from "~/space/viewRegistry";
import { File } from "~/ui/icons";
import {
  createInteractionTargetStore,
  defaultInteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import {
  useActiveInteractionTarget,
  useConversationDraft,
} from "~/domains/interaction/target/useInteractionTarget";

const session = {
  environmentId: EnvironmentId.make("draft-test"),
  localSubjectId: "owner",
  canSend: true,
};

const conversationId = ConversationId.make("main-browser-test");
const attachment = { id: "notes", name: "notes.txt", mimeType: "text/plain", sizeBytes: 42 };
const storageKey = `exodus:interaction:v2:["draft-test","owner"]:exodus:interaction-draft:v1:${conversationId}`;
const fileView = defineViewManifest({
  kind: "file",
  domain: "files",
  title: (file) => file.path,
  icon: File,
  containers: ["resources"],
  identityKey: (file) => file.path,
  persistenceKey: (file) => file.path,
  load: async () => ({ default: () => null }),
  defaultEnabled: true,
  disableable: false,
});

function DraftSurface({ label }: { readonly label: string }) {
  const draft = useConversationDraft(conversationId);
  const store = defaultInteractionTargetStore;
  return (
    <section aria-label={label}>
      <input
        aria-label="Draft text"
        value={draft?.text ?? ""}
        onChange={(event) => store.setDraftText(conversationId, event.currentTarget.value)}
      />
      <p>{draft?.attachments.map((ref) => ref.name).join(", ") || "No attachments"}</p>
      <button type="button" onClick={() => store.addDraftAttachment(conversationId, attachment)}>
        Attach notes
      </button>
      <button
        type="button"
        onClick={() => store.removeDraftAttachment(conversationId, attachment.id)}
      >
        Remove notes
      </button>
    </section>
  );
}

function SpaceComposition({ spaces }: { readonly spaces: SpaceStore }) {
  const { activeSpace } = useSyncExternalStore(spaces.subscribe, spaces.getSnapshot);
  const target = useActiveInteractionTarget();
  return (
    <>
      <output aria-label="Active target">{target?.conversationId ?? "None"}</output>
      <h1>{activeSpace.name}</h1>
      {activeSpace.isDefault && <DraftSurface label="Timeline composer" />}
    </>
  );
}

it("shares every draft edit and clears both surfaces when the submitted snapshot is confirmed", async () => {
  const store = defaultInteractionTargetStore;
  store.setSession(session);
  await using screen = await render(
    <>
      <DraftSurface label="Timeline composer" />
      <DraftSurface label="Floating composer" />
    </>,
    { router: false },
  );
  const timeline = screen.getByRole("region", { name: "Timeline composer" });
  const floating = screen.getByRole("region", { name: "Floating composer" });

  try {
    await timeline.getByRole("textbox").fill("Draft from timeline");
    await expect.element(floating.getByRole("textbox")).toHaveValue("Draft from timeline");
    await floating.getByRole("textbox").fill("Changed in floating composer");
    await expect.element(timeline.getByRole("textbox")).toHaveValue("Changed in floating composer");

    await floating.getByRole("button", { name: "Attach notes" }).click();
    await expect.element(timeline.getByText("notes.txt")).toBeVisible();
    await timeline.getByRole("button", { name: "Remove notes" }).click();
    await expect.element(floating.getByText("No attachments")).toBeVisible();
    await timeline.getByRole("button", { name: "Attach notes" }).click();
    await expect.element(floating.getByText("notes.txt")).toBeVisible();

    const submitted = store.getDraft(conversationId)!;
    await act(() => store.clearDraft(conversationId, submitted));
    for (const surface of [timeline, floating]) {
      await expect.element(surface.getByRole("textbox")).toHaveValue("");
      await expect.element(surface.getByText("No attachments")).toBeVisible();
    }
  } finally {
    await act(() => store.clearDraft(conversationId));
    store.flushPersistence();
    window.localStorage.removeItem(storageKey);
  }
});

it("keeps the target and draft through Space switches, remount and browser persistence", async () => {
  const store = defaultInteractionTargetStore;
  store.setSession(session);
  const spaces = createSpaceStore({ storage: null, viewManifests: [fileView] });
  const originalSpaceId = spaces.getSnapshot().activeSpaceId;
  const otherSpace = spaces.createSpace({ name: "Research Space", mode: "blank", activate: false });
  await using screen = await render(<SpaceComposition spaces={spaces} />, { router: false });

  try {
    await act(() => store.setExplicitTarget({ conversationId }, "user-select"));
    const target = store.getActiveTarget();
    const composer = screen.getByRole("region", { name: "Timeline composer" });
    await composer.getByRole("textbox").fill("Keep this draft");
    await composer.getByRole("button", { name: "Attach notes" }).click();
    const draft = store.getDraft(conversationId);

    await act(() => {
      expect(spaces.switchSpace(otherSpace.id)).toBe(true);
      expect(
        spaces.openResourceInTemporaryLayer({
          kind: "file",
          projectId: ProjectId.make("research"),
          path: "notes.txt",
        }),
      ).toBe(true);
    });
    await expect.element(screen.getByRole("heading", { name: "Research Space" })).toBeVisible();
    await expect.element(composer).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("status", { name: "Active target" }))
      .toHaveTextContent(conversationId);
    expect(store.getActiveTarget()).toBe(target);
    expect(store.getDraft(conversationId)).toBe(draft);

    await act(() => spaces.switchSpace(originalSpaceId));
    await expect.element(composer.getByRole("textbox")).toHaveValue("Keep this draft");
    await expect.element(composer.getByText("notes.txt")).toBeVisible();
    await screen.unmount();

    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(storageKey)).toContain("Keep this draft");
    const reloaded = createInteractionTargetStore({ session });
    expect(reloaded.getDraft(conversationId)).toEqual(draft);
    expect(reloaded.getActiveTarget()).toBeNull();
  } finally {
    spaces.dispose();
    await act(() => {
      store.clearDraft(conversationId);
      store.setExplicitTarget(null, "command");
    });
    store.flushPersistence();
    window.localStorage.removeItem(storageKey);
  }
});
