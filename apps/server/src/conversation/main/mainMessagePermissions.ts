import type { MainSendPayload } from "@exodus/contracts/conversation";
import { hasLeadingProviderCommand } from "@exodus/contracts/execution";
import { publicFeedTarget } from "@exodus/contracts/observation";
import type { MessageId as NativeMessageId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

import { personalDocumentTitle } from "../../access/disclosure/personalDocument.ts";
import { readPublicFeedGrant } from "../../access/disclosure/publicFeedGrant.ts";
import { readFileTaskReviewProjectScope } from "../../access/project-grants/fileTaskReviewScope.ts";
import { hasMessageBoundPermission } from "../../execution/binding/executionSnapshots.ts";
import { readEditorGrantRevision } from "../../execution/context/editorDisclosure.ts";
import type { PreparedMainSend } from "./mainSendPreflight.ts";

// A single message owns these permissions. Neither a continuation nor a steer may inherit them.
export function acceptsSingleMessageRequest(
  prep: PreparedMainSend,
  payload: MainSendPayload,
  continuation: boolean,
) {
  if (hasMessageBoundPermission(prep.steeredTargetSnapshot)) return false;
  const requests = [
    payload.documentDraft,
    payload.fileTaskReview,
    payload.editorDisclosure,
    payload.publicFeedRequest,
    payload.matterWork,
  ].filter(Boolean);
  if (requests.length === 0) return true;
  return (
    !continuation &&
    requests.length === 1 &&
    (!payload.fileTaskReview || payload.matterId === undefined) &&
    payload.steerTargetRunId === undefined &&
    payload.composerContext === undefined &&
    !payload.attachments?.length &&
    !hasLeadingProviderCommand(payload.text) &&
    payload.heldQueueDisposition === undefined
  );
}

export const resolveMessagePermissions = Effect.fn(
  "ExodusRuntimeAdapter.resolveMessagePermissions",
)(function* (
  prep: PreparedMainSend,
  payload: MainSendPayload,
  messageId: NativeMessageId,
  fileSystem?: FileSystem.FileSystem,
) {
  const { botId } = prep.bot;
  if (payload.fileTaskReview) {
    if (
      prep.targetProjectId === null ||
      prep.existingBinding?.bindingId !== prep.targetBindingId ||
      prep.workspaceIdentity.cwd !== prep.targetCwd
    )
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    const scope = yield* readFileTaskReviewProjectScope(
      botId,
      prep.targetProjectId,
      prep.targetCwd,
      fileSystem,
    );
    if (!scope) return yield* Effect.fail({ _tag: "permission_denied" } as const);
    return { fileTaskReview: { messageId, ...scope } };
  }
  if (payload.publicFeedRequest !== undefined) {
    const feedUrl = publicFeedTarget(payload.publicFeedRequest.feedUrl);
    if (!feedUrl) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    const grant = yield* readPublicFeedGrant(botId);
    if (!grant.enabled || grant.revision !== payload.publicFeedRequest.grantRevision)
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    return { publicFeedRequest: { botId, messageId, feedUrl, grantRevision: grant.revision } };
  }
  const target = payload.editorDisclosure;
  if (!target) return {};
  if ("documentId" in target) {
    if (target.ownerBotId !== botId || !(yield* personalDocumentTitle(target.documentId, botId)))
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    return { editorDisclosure: { target, botId, messageId, grantRevision: null } };
  }
  if (prep.targetProjectId !== null && prep.targetProjectId !== target.projectId)
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  const grantRevision = yield* readEditorGrantRevision(botId, target.projectId);
  if (grantRevision === undefined)
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  return { editorDisclosure: { target, botId, messageId, grantRevision } };
});
