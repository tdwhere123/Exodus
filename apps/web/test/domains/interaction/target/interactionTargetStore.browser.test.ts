import { EnvironmentId, ConversationId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

const session = {
  environmentId: EnvironmentId.make("draft-test"),
  localSubjectId: "owner",
  canSend: true,
};

it("publishes edits and deletions from a different browser document through storage events", async () => {
  const conversation = ConversationId.make("storage-event-draft");
  const key = `exodus:interaction:v2:["draft-test","owner"]:exodus:interaction-draft:v1:${conversation}`;
  const frame = document.createElement("iframe");
  document.body.append(frame);

  const reader = createInteractionTargetStore({ session });
  const writer = createInteractionTargetStore({
    session,
    storage: frame.contentWindow!.localStorage,
    persistDebounceMs: 0,
  });
  const snapshots = vi.fn(() => reader.getDraft(conversation)?.text);
  const stop = reader.subscribe(snapshots);
  try {
    expect(reader.getDraft(conversation)).toBeUndefined();
    writer.setDraftText(conversation, "From another document");
    await expect.poll(() => snapshots.mock.results.at(-1)?.value).toBe("From another document");
    writer.clearDraft(conversation);
    await expect.poll(() => snapshots.mock.calls.length).toBe(2);
    expect(snapshots.mock.results.at(-1)?.value).toBeUndefined();
  } finally {
    stop();
    localStorage.removeItem(key);
    frame.remove();
  }
});
