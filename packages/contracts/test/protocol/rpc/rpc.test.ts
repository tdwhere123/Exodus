import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "../../../src/access/session/auth.ts";
import { ManageSkillPackageCommand } from "../../../src/bot/identity/bots.ts";
import { clientRpcRequiredScopes } from "../../../src/access/session/clientRpcPermissions.ts";
import {
  AssetCreateUrlResult,
  AttachmentCreateUploadUrlResult,
} from "../../../src/content/artifact/assets.ts";
import {
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_EXTERNAL_ACCOUNT_METHODS,
  EXODUS_EXTERNAL_MCP_METHODS,
  EXODUS_INBOX_NOTIFICATION_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MATTER_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
  EXODUS_PUBLIC_FEED_GRANT_METHOD,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_PERSONAL_READ_FOLDER_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_VOICE_METHODS,
  EXODUS_WS_METHODS,
} from "../../../src/protocol/rpc/exodusRpc.ts";
import {
  GrantSourceDisclosurePayload,
  PutAutomationGrantPayload,
  RevokeAutomationGrantPayload,
  RevokeSourceDisclosurePayload,
} from "../../../src/automation/grant/commands.ts";
import {
  ConfirmAutomationProposalPayload,
  RejectAutomationProposalPayload,
} from "../../../src/automation/rule/commands.ts";
import { EXECUTION_WS_METHODS } from "../../../src/execution/commands/executionRpc.ts";
import { WORKSPACE_COLLAB_METHODS } from "../../../src/workspace/files/collaboration.ts";
import { WS_METHODS, WsRpcGroup } from "../../../src/protocol/rpc/rpc.ts";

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

  it("registers only the current execution methods", () => {
    const registered = new Set<string>(WsRpcGroup.requests.keys());
    for (const method of Object.values(EXECUTION_WS_METHODS)) {
      expect(registered.has(method)).toBe(true);
      expect(method.startsWith("execution.")).toBe(true);
      expect(registered.has(method.replace(/^execution\./, "orchestration."))).toBe(false);
    }
  });

  it("rejects server-internal commands sent to dispatchCommand", () => {
    const dispatchCommand = WsRpcGroup.requests.get(EXECUTION_WS_METHODS.dispatchCommand);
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
      ...Object.values(EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS),
      ...Object.values(WS_METHODS),
      ...Object.values(EXECUTION_WS_METHODS),
      ...Object.values(EXODUS_WS_METHODS),
      ...Object.values(EXODUS_PERSONA_QUERY_METHODS),
      ...Object.values(EXODUS_TIMELINE_QUERY_METHODS),
      ...Object.values(EXODUS_RICH_CONTENT_QUERY_METHODS),
      ...Object.values(EXODUS_PERSONAL_READ_FOLDER_METHODS),
      ...Object.values(EXODUS_OBSERVATION_QUERY_METHODS),
      ...Object.values(EXODUS_OBSERVATION_SOURCE_QUERY_METHODS),
      EXODUS_PUBLIC_FEED_GRANT_METHOD,
      ...Object.values(EXODUS_EXTERNAL_ACCOUNT_METHODS),
      ...Object.values(EXODUS_EXTERNAL_MCP_METHODS),
      ...Object.values(EXODUS_INBOX_NOTIFICATION_METHODS),
      ...Object.values(EXODUS_USAGE_QUERY_METHODS),
      ...Object.values(EXODUS_VOICE_METHODS),
      ...Object.values(EXODUS_LIFECYCLE_QUERY_METHODS),
      ...Object.values(EXODUS_MILESTONE_DEEP_LINK_METHODS),
      ...Object.values(EXODUS_MATTER_METHODS),
      ...Object.values(WORKSPACE_COLLAB_METHODS),
    ];

    expect(new Set(WsRpcGroup.requests.keys())).toEqual(new Set(expectedMethods));
    expect(WsRpcGroup.requests.size).toBe(expectedMethods.length);
    for (const removedMethod of [
      "exodus.automation.putGrant",
      "exodus.automation.revokeGrant",
      "exodus.automation.confirmProposal",
      "exodus.automation.rejectProposal",
      "exodus.disclosure.grant",
      "exodus.disclosure.revoke",
    ]) {
      expect(WsRpcGroup.requests.has(removedMethod)).toBe(false);
    }
  });

  it("separates website preview from managing a Bot's public feed grant", () => {
    expect(
      clientRpcRequiredScopes(EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.news, undefined),
    ).toEqual([AuthOrchestrationOperateScope]);
    expect(clientRpcRequiredScopes(EXODUS_PUBLIC_FEED_GRANT_METHOD, undefined)).toEqual([
      AuthAccessWriteScope,
    ]);
  });

  it("guards exact Work detail as a human read-only query", () => {
    expect(clientRpcRequiredScopes(EXODUS_WS_METHODS.readWorkDetail, undefined)).toEqual([
      AuthOrchestrationReadScope,
    ]);
    const method = WsRpcGroup.requests.get(EXODUS_WS_METHODS.readWorkDetail)!;
    const decode = Schema.decodeUnknownExit(method.payloadSchema, { onExcessProperty: "error" });
    expect(Exit.isSuccess(decode({ workItemId: "work-1" }))).toBe(true);
    expect(Exit.isFailure(decode({ workItemId: "work-1", environmentId: "other" }))).toBe(true);
  });

  it("guards the exact completed Work history page as a bounded human read", () => {
    expect(clientRpcRequiredScopes(EXODUS_WS_METHODS.readWorkHistory, undefined)).toEqual([
      AuthOrchestrationReadScope,
    ]);
    const method = WsRpcGroup.requests.get(EXODUS_WS_METHODS.readWorkHistory)!;
    const decode = Schema.decodeUnknownExit(method.payloadSchema, { onExcessProperty: "error" });
    const input = { dispatcher: "all", order: "created_asc", limit: 50 };
    expect(Exit.isSuccess(decode(input))).toBe(true);
    expect(Exit.isFailure(decode({ ...input, limit: 51 }))).toBe(true);
    expect(Exit.isFailure(decode({ ...input, environmentId: "other" }))).toBe(true);
    expect(Exit.isFailure(decode({ ...input, cursor: "invalid / cursor" }))).toBe(true);
  });

  it("guards a bounded exact timeline Work batch as read-only", () => {
    expect(clientRpcRequiredScopes(EXODUS_WS_METHODS.readWorkBatch, undefined)).toEqual([
      AuthOrchestrationReadScope,
    ]);
    const method = WsRpcGroup.requests.get(EXODUS_WS_METHODS.readWorkBatch)!;
    const decode = Schema.decodeUnknownExit(method.payloadSchema, { onExcessProperty: "error" });
    const input = { conversationId: "conversation-1", workItemIds: ["work-1"] };
    expect(Exit.isSuccess(decode(input))).toBe(true);
    expect(Exit.isFailure(decode({ ...input, workItemIds: ["work-1", "work-1"] }))).toBe(true);
    expect(Exit.isFailure(decode({ ...input, workItemIds: [] }))).toBe(true);
    expect(Exit.isFailure(decode({ ...input, environmentId: "other" }))).toBe(true);
  });

  it("guards historical delivery metadata as a bounded human read, not a request to access content", () => {
    expect(clientRpcRequiredScopes(EXODUS_WS_METHODS.readWorkDeliveryHistory, undefined)).toEqual([
      AuthOrchestrationReadScope,
    ]);
    const method = WsRpcGroup.requests.get(EXODUS_WS_METHODS.readWorkDeliveryHistory)!;
    const decode = Schema.decodeUnknownExit(method.payloadSchema, { onExcessProperty: "error" });
    expect(Exit.isSuccess(decode({ limit: 50, botId: "bot-1" }))).toBe(true);
    expect(Exit.isFailure(decode({ limit: 51 }))).toBe(true);
    expect(Exit.isFailure(decode({ limit: 0 }))).toBe(true);
    expect(Exit.isFailure(decode({ limit: 1, cursor: "invalid / cursor" }))).toBe(true);
    expect(Exit.isFailure(decode({ limit: 1, environmentId: "other" }))).toBe(true);
    expect(Exit.isFailure(decode({ limit: 1, includeSource: true }))).toBe(true);
  });

  it("keeps personal folder scope reads and changes separate and guarded", () => {
    for (const method of Object.values(EXODUS_PERSONAL_READ_FOLDER_METHODS)) {
      expect(clientRpcRequiredScopes(method, undefined)).toEqual([AuthAccessWriteScope]);
    }
    const list = WsRpcGroup.requests.get(EXODUS_PERSONAL_READ_FOLDER_METHODS.list)!;
    const manage = WsRpcGroup.requests.get(EXODUS_PERSONAL_READ_FOLDER_METHODS.manage)!;
    const decodeList = Schema.decodeUnknownExit(list.payloadSchema, { onExcessProperty: "error" });
    const decodeManage = Schema.decodeUnknownExit(manage.payloadSchema, {
      onExcessProperty: "error",
    });
    expect(Exit.isSuccess(decodeList({ botId: "bot-1" }))).toBe(true);
    expect(Exit.isFailure(decodeList({ botId: "bot-1", action: "confirm" }))).toBe(true);
    expect(Exit.isFailure(decodeManage({ botId: "bot-1", action: "list" }))).toBe(true);
  });

  it("requires both orchestration and settings rights to change skill packages", () => {
    expect(
      clientRpcRequiredScopes(EXODUS_WS_METHODS.dispatchCommand, {
        command: ManageSkillPackageCommand,
      }),
    ).toEqual([AuthOrchestrationOperateScope, AuthOrchestrationReadScope, AuthSettingsWriteScope]);
  });

  it("declares distinct read and operate scopes for inbox archive requests", () => {
    expect(clientRpcRequiredScopes(EXODUS_INBOX_NOTIFICATION_METHODS.list, undefined)).toEqual([
      AuthOrchestrationReadScope,
    ]);
    expect(
      clientRpcRequiredScopes(EXODUS_INBOX_NOTIFICATION_METHODS.setArchived, undefined),
    ).toEqual([AuthOrchestrationOperateScope]);
  });

  it("requires a read grant for matters and a separate operate grant for changes", () => {
    expect(clientRpcRequiredScopes(EXODUS_MATTER_METHODS.query, undefined)).toEqual([
      AuthOrchestrationReadScope,
    ]);
    expect(clientRpcRequiredScopes(EXODUS_MATTER_METHODS.change, undefined)).toEqual([
      AuthOrchestrationOperateScope,
      AuthOrchestrationReadScope,
    ]);
  });

  it("requires operate scope for both voice methods", () => {
    for (const method of [EXODUS_VOICE_METHODS.synthesize, EXODUS_VOICE_METHODS.cancel]) {
      expect(clientRpcRequiredScopes(method, undefined)).toEqual([AuthOrchestrationOperateScope]);
    }
  });

  it("rejects client-supplied actor or caller properties on observation command payloads", () => {
    const rejectExcess = <T, E extends Record<string, unknown>>(
      schema: Schema.Codec<T, E>,
      valid: E,
    ) => {
      const decode = Schema.decodeUnknownExit(schema, { onExcessProperty: "error" });
      const withActor: unknown = { ...valid, actor: { kind: "user" } };
      const withCaller: unknown = { ...valid, caller: { kind: "bot_main" } };
      expect(Exit.isFailure(decode(withActor))).toBe(true);
      expect(Exit.isFailure(decode(withCaller))).toBe(true);
    };
    const ceiling = {
      schemaVersion: 1 as const,
      sourceSelectors: [{ ownerKind: "user_private" as const }],
      triggers: ["webhook" as const],
      allowedActions: [
        {
          schemaVersion: 1 as const,
          executorKind: "bot_worker" as const,
          toolIds: [],
          audience: { kind: "bot_private" as const, botId: "bot-1" },
        },
      ],
      allowedToolIds: [],
      runtimeCeiling: { maxRuntimeMode: "approval-required" as const },
      allowedAudiences: [{ kind: "bot_private" as const, botId: "bot-1" }],
      minIntervalMs: 0,
      quotaWindowMs: 60_000,
      maxRunsPerWindow: 1,
      maxCostUnitsPerWindow: null,
      maxConcurrency: 1,
      maxDepth: 0,
      maxFanOut: 1,
      allowWebhook: true,
      allowOfflineCatchup: false,
    };
    rejectExcess(PutAutomationGrantPayload, {
      grantId: "g-1",
      botId: "bot-1",
      projectId: null,
      ceiling,
    });
    rejectExcess(RevokeAutomationGrantPayload, { grantId: "g-1", botId: "bot-1", projectId: null });
    rejectExcess(ConfirmAutomationProposalPayload, {
      subscriptionId: "sub-1",
      ruleId: "rule-1",
      proposalDigest: "digest-1",
      proposalRequestId: "req-1",
      grantId: "g-1",
      expectedGrantRevision: 1,
    });
    rejectExcess(RejectAutomationProposalPayload, {
      subscriptionId: "sub-1",
      ruleId: "rule-1",
      proposalDigest: "digest-1",
      proposalRequestId: "req-1",
    });
    rejectExcess(GrantSourceDisclosurePayload, { targetBotId: "bot-1", subscriptionId: "sub-1" });
    rejectExcess(RevokeSourceDisclosurePayload, { disclosureId: "disc-1" });
  });
});
