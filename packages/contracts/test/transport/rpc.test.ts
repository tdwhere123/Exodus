import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { AssetCreateUrlResult, AttachmentCreateUploadUrlResult } from "../../src/content/assets.ts";
import {
  EXODUS_AUTOMATION_COMMAND_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_WS_METHODS,
} from "../../src/exodus/rpc.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "../../src/orchestration/v2/orchestrationV2.ts";
import { WS_METHODS, WsRpcGroup } from "../../src/transport/rpc.ts";

describe("WebSocket RPC contracts", () => {
  it("only accepts asset and upload URLs on their own server routes", () => {
    const decodeAsset = Schema.decodeUnknownExit(AssetCreateUrlResult);
    const decodeUpload = Schema.decodeUnknownExit(AttachmentCreateUploadUrlResult);
    const expiresAt = 10_000;

    expect(
      Exit.isSuccess(
        decodeAsset({ relativeUrl: "/api/assets/token.sig/my%20file.png", expiresAt }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decodeUpload({
          relativeUrl: "/api/attachments/upload/token.sig",
          expiresAt,
          attachmentId: "attachment",
        }),
      ),
    ).toBe(true);

    for (const relativeUrl of [
      "data:text/plain,hello",
      "file:///tmp/document",
      "https://other.example/document",
      "//other.example/document",
      "/api/assets/token/../../../other",
    ]) {
      expect(Exit.isFailure(decodeAsset({ relativeUrl, expiresAt }))).toBe(true);
      expect(
        Exit.isFailure(decodeUpload({ relativeUrl, expiresAt, attachmentId: "attachment" })),
      ).toBe(true);
    }
  });

  it("rejects server-internal commands sent to dispatchCommand", () => {
    const dispatchCommand = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
    if (dispatchCommand === undefined) throw new Error("dispatchCommand is not registered");
    const decode = Schema.decodeUnknownExit(dispatchCommand.payloadSchema);

    expect(
      Exit.isFailure(
        decode({
          type: "checkpoint.rollback.fail",
          commandId: "forged-rollback-failure",
          threadId: "thread-1",
          requestId: "rollback-1",
          message: "Forged failure.",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decode({
          type: "checkpoint.rollback",
          commandId: "rollback-1",
          threadId: "thread-1",
          scopeId: "scope-1",
          checkpointId: "checkpoint-1",
        }),
      ),
    ).toBe(true);
  });

  it("lets the server pick a new worktree's folder", () => {
    const createWorktree = WsRpcGroup.requests.get(WS_METHODS.vcsCreateWorktree);
    if (createWorktree === undefined) throw new Error("vcs.createWorktree is not registered");
    const decode = Schema.decodeUnknownExit(createWorktree.payloadSchema);
    const request = { cwd: "/repo", refName: "main", newRefName: "feature/x" };

    expect(Exit.isSuccess(decode({ ...request, path: null }))).toBe(true);
    expect(Exit.isFailure(decode({ ...request, path: "/repo/.git/hooks" }))).toBe(true);
  });

  it("registers every declared WebSocket RPC method in WsRpcGroup", () => {
    const expectedMethods = [
      ...Object.values(EXODUS_AUTOMATION_COMMAND_METHODS),
      ...Object.values(EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS),
      ...Object.values(EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS),
      ...Object.values(WS_METHODS),
      ...Object.values(ORCHESTRATION_V2_WS_METHODS),
      ...Object.values(EXODUS_WS_METHODS),
      ...Object.values(EXODUS_PERSONA_QUERY_METHODS),
      ...Object.values(EXODUS_TIMELINE_QUERY_METHODS),
      ...Object.values(EXODUS_RICH_CONTENT_QUERY_METHODS),
      ...Object.values(EXODUS_OBSERVATION_QUERY_METHODS),
      ...Object.values(EXODUS_USAGE_QUERY_METHODS),
      ...Object.values(EXODUS_LIFECYCLE_QUERY_METHODS),
      ...Object.values(EXODUS_MILESTONE_DEEP_LINK_METHODS),
    ];

    expect(new Set(WsRpcGroup.requests.keys())).toEqual(new Set(expectedMethods));
    expect(WsRpcGroup.requests.size).toBe(expectedMethods.length);
  });
});
