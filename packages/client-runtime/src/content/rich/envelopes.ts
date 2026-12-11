import {
  RichViewActionCommand,
  RichViewActionCommandPayload,
  RichViewLocalActionEnvelope,
  RichViewServerActionEnvelope,
  type RichActionId,
  type RichArtifactPreviewMode,
  type RichComponentId,
  type RichPrimitiveStateValue,
  type RichServerActionKind,
  type RichViewActionEnvelope,
  type RichViewId,
} from "@exodus/contracts/content";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { ConversationId, EntityVersion } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";
import { applyRichViewLocalAction, type RichContentLocalUiState } from "./selectors.ts";

const decodeLocalActionEnvelope = Schema.decodeSync(RichViewLocalActionEnvelope);
const decodeServerActionEnvelope = Schema.decodeSync(RichViewServerActionEnvelope);
const decodeRichViewCommandPayload = Schema.decodeSync(RichViewActionCommandPayload);
const encodeRichViewCommandPayload = Schema.encodeSync(RichViewActionCommandPayload);

export function makeSetStateEnvelope(input: {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly key: string;
  readonly value: RichPrimitiveStateValue;
}): RichViewLocalActionEnvelope {
  return decodeLocalActionEnvelope({
    channel: "local",
    actionKind: "@Set",
    viewId: input.viewId,
    componentId: input.componentId,
    key: input.key,
    value: input.value,
  });
}

export function makeToggleStateEnvelope(input: {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly key: string;
  readonly item?: string;
}): RichViewLocalActionEnvelope {
  return decodeLocalActionEnvelope({
    channel: "local",
    actionKind: "@Toggle",
    viewId: input.viewId,
    componentId: input.componentId,
    key: input.key,
    ...(input.item !== undefined ? { item: input.item } : {}),
  });
}

export function makeResetStateEnvelope(input: {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly key?: string;
}): RichViewLocalActionEnvelope {
  return decodeLocalActionEnvelope({
    channel: "local",
    actionKind: "@Reset",
    viewId: input.viewId,
    componentId: input.componentId,
    ...(input.key !== undefined ? { key: input.key } : {}),
  });
}

export function makeOpenArtifactEnvelope(input: {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly sourceRef: SourceRevisionRef;
  readonly previewMode?: RichArtifactPreviewMode;
}): RichViewLocalActionEnvelope {
  return decodeLocalActionEnvelope({
    channel: "local",
    actionKind: "@OpenArtifact",
    viewId: input.viewId,
    componentId: input.componentId,
    sourceRef: input.sourceRef,
    ...(input.previewMode !== undefined ? { previewMode: input.previewMode } : {}),
  });
}

export function makeJumpSourceEnvelope(input: {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly sourceRef: SourceRevisionRef;
}): RichViewLocalActionEnvelope {
  return decodeLocalActionEnvelope({
    channel: "local",
    actionKind: "@JumpSource",
    viewId: input.viewId,
    componentId: input.componentId,
    sourceRef: input.sourceRef,
  });
}

export function makeSubmitActionEnvelope(input: {
  readonly actionId: RichActionId;
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly componentId: RichComponentId;
  readonly actionKind?: RichServerActionKind;
  readonly values: Readonly<Record<string, RichPrimitiveStateValue>>;
  readonly include?: ReadonlyArray<string>;
  readonly summary?: string;
  readonly conversationId?: ConversationId;
}): RichViewServerActionEnvelope {
  return decodeServerActionEnvelope({
    channel: "server",
    actionId: input.actionId,
    viewId: input.viewId,
    sourceVersion: input.sourceVersion,
    componentId: input.componentId,
    actionKind: input.actionKind ?? "submit",
    payload: {
      values: { ...input.values },
      ...(input.include !== undefined ? { include: [...input.include] } : {}),
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
    },
    ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
  });
}

export type RichActionDispatchRoute =
  | {
      readonly channel: "local";
      readonly nextState: RichContentLocalUiState;
      readonly rpcEnvelope: null;
    }
  | {
      readonly channel: "server";
      readonly nextState: RichContentLocalUiState;
      readonly rpcEnvelope: RichViewServerActionEnvelope;
    };

export function routeRichViewAction(
  state: RichContentLocalUiState,
  envelope: RichViewActionEnvelope,
): RichActionDispatchRoute {
  if (envelope.channel === "local") {
    return {
      channel: "local",
      nextState: applyRichViewLocalAction(state, envelope),
      rpcEnvelope: null,
    };
  }
  return {
    channel: "server",
    nextState: state,
    rpcEnvelope: decodeServerActionEnvelope(envelope),
  };
}

export function makeRichViewCommandEnvelope(input: {
  readonly requestId: string;
  readonly envelope: RichViewServerActionEnvelope;
}): CommandEnvelope<typeof RichViewActionCommand> {
  const payload = decodeRichViewCommandPayload({
    envelope: decodeServerActionEnvelope(input.envelope),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: RichViewActionCommand,
    payload: encodeRichViewCommandPayload(payload),
  });
}
