import { describe, expect, it } from "vite-plus/test";
import { ConversationId } from "@exodus/contracts/protocol/identity";
import { ChatAttachmentId } from "@exodus/contracts/content";
import { canFollowProjectSwitch } from "~/domains/interaction/composer/projectDraftSwitch";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

describe("follow a deliberate project switch", () => {
  it("can carry a literal text draft with a matching original pointer", () => {
    const store = createInteractionTargetStore({ storage: null });
    const id = ConversationId.make("daily");
    store.setDraftText(id, "Review this project", undefined, 4);
    const draft = store.getDraft(id);
    expect(canFollowProjectSwitch(draft, 4)).toBe(true);
    expect(canFollowProjectSwitch(draft, 5)).toBe(false);
    expect(
      canFollowProjectSwitch(
        {
          ...draft!,
          richDoc: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "Review this project" }] },
            ],
          },
        },
        4,
      ),
    ).toBe(true);
  });
  it("does not retarget the same text if an attachment, mention or explicit Matter is involved", () => {
    const store = createInteractionTargetStore({ storage: null });
    const id = ConversationId.make("daily");
    store.setDraftText(id, "Review this project", undefined, 4);
    const draft = store.getDraft(id)!;
    expect(
      canFollowProjectSwitch(
        { ...draft, mainTarget: { expectedVersion: 4, matterId: "matter" } },
        4,
      ),
    ).toBe(false);
    expect(
      canFollowProjectSwitch(
        {
          ...draft,
          richDoc: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "mention", attrs: { id: "file" } }] }],
          },
        },
        4,
      ),
    ).toBe(false);
    store.addDraftAttachment(id, {
      id: ChatAttachmentId.make("test"),
      name: "report.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sizeBytes: 10,
    });
    expect(canFollowProjectSwitch(store.getDraft(id), 4)).toBe(false);
  });
});
