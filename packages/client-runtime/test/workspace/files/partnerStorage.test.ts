import { expect, it } from "@effect/vitest";
import { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import { partnerStorage } from "../../../src/workspace/files/partnerStorage.ts";

it("counts trash once at the owner, excludes project files and retains incomplete totals", () => {
  const owner = BotId.make("owner"),
    peer = BotId.make("peer");
  const file = {
    documentId: "one",
    ownerBotId: owner,
    sharedWith: [peer],
    title: "one.md",
    projectId: null,
    updatedAt: "now",
    byteSize: 7,
  };
  const totals = partnerStorage([
    file,
    { ...file, documentId: "two", trashToken: "token" },
    { ...file, documentId: "three", byteSize: null },
    { ...file, documentId: "four", projectId: ProjectId.make("external") },
  ]);
  expect(totals.get(owner)).toEqual({ bytes: 14, incomplete: true });
  expect(totals.has(peer)).toBe(false);
});
