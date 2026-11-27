import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { EntityVersion } from "@exodus/contracts/protocol/identity";
import {
  RichViewActionCommand,
  RichViewActionCommandPayload,
  RichViewLocalActionEnvelope,
  RichViewServerActionEnvelope,
  type RichActionId,
  type RichArtifactPreviewMode,
  type RichComponentId,
  type RichFormFieldValue,
  type RichViewActionEnvelope,
  type RichViewId,
} from "@exodus/contracts/content";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";
import { type RichContentLocalUiState, applyRichViewLocalAction } from "./selectors.ts";

const decodeLocalActionEnvelope = Schema.decodeSync(RichViewLocalActionEnvelope);
const decodeServerActionEnvelope = Schema.decodeSync(RichViewServerActionEnvelope);
const decodeRichViewCommandPayload = Schema.decodeSync(RichViewActionCommandPayload);
const encodeRichViewCommandPayload = Schema.encodeSync(RichViewActionCommandPayload);

export function makeSortTableEnvelope(input: {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly columnKey: string;
  readonly direction: "asc" | "desc" | "none";
}): RichViewLocalActionEnvelope {
  return decodeLocalActionEnvelope({
    channel: "local",
    actionKind: "sort",
    viewId: input.viewId,
    componentId: input.componentId,
    columnKey: input.columnKey,
    direction: input.direction,
  });
}

export function makeFilterTableEnvelope(input: {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly query: string;
  readonly columnKey?: string;
}): RichViewLocalActionEnvelope {
  return decodeLocalActionEnvelope({
    channel: "local",
    actionKind: "filter",
    viewId: input.viewId,
    componentId: input.componentId,
    query: input.query,
    ...(input.columnKey !== undefined ? { columnKey: input.columnKey } : {}),
  });
}

export function makeCollapseComponentEnvelope(input: {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly collapsed: boolean;
}): RichViewLocalActionEnvelope {
  return decodeLocalActionEnvelope({
    channel: "local",
    actionKind: "collapse",
    viewId: input.viewId,
    componentId: input.componentId,
    collapsed: input.collapsed,
  });
}

export function makeZoomComponentEnvelope(input: {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly zoomLevel: number;
}): RichViewLocalActionEnvelope {
  return decodeLocalActionEnvelope({
    channel: "local",
    actionKind: "zoom",
    viewId: input.viewId,
    componentId: input.componentId,
    zoomLevel: input.zoomLevel,
  });
}

export function makeOpenArtifactPreviewEnvelope(input: {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly sourceRef: SourceRevisionRef;
  readonly previewMode: RichArtifactPreviewMode;
}): RichViewLocalActionEnvelope {
  return decodeLocalActionEnvelope({
    channel: "local",
    actionKind: "open_artifact_preview",
    viewId: input.viewId,
    componentId: input.componentId,
    sourceRef: input.sourceRef,
    previewMode: input.previewMode,
  });
}

export function makeChoiceSubmitEnvelope(input: {
  readonly actionId: RichActionId;
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly componentId: RichComponentId;
  readonly selectedOptionIds: ReadonlyArray<string>;
}): RichViewServerActionEnvelope {
  return decodeServerActionEnvelope({
    channel: "server",
    actionId: input.actionId,
    viewId: input.viewId,
    sourceVersion: input.sourceVersion,
    componentId: input.componentId,
    actionKind: "choice_submit",
    payload: {
      selectedOptionIds: [...input.selectedOptionIds],
    },
  });
}

export function makeContinueWithSelectionEnvelope(input: {
  readonly actionId: RichActionId;
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly componentId: RichComponentId;
  readonly selectedOptionIds: ReadonlyArray<string>;
  readonly note?: string;
}): RichViewServerActionEnvelope {
  return decodeServerActionEnvelope({
    channel: "server",
    actionId: input.actionId,
    viewId: input.viewId,
    sourceVersion: input.sourceVersion,
    componentId: input.componentId,
    actionKind: "continue_with_selection",
    payload: {
      selectedOptionIds: [...input.selectedOptionIds],
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
  });
}

export function makeFormSubmitEnvelope(input: {
  readonly actionId: RichActionId;
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly componentId: RichComponentId;
  readonly values: Readonly<Record<string, RichFormFieldValue>>;
}): RichViewServerActionEnvelope {
  return decodeServerActionEnvelope({
    channel: "server",
    actionId: input.actionId,
    viewId: input.viewId,
    sourceVersion: input.sourceVersion,
    componentId: input.componentId,
    actionKind: "form_submit",
    payload: {
      values: { ...input.values },
    },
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
