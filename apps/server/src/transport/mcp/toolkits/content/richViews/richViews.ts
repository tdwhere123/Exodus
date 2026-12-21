import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import { RichViewCreateError, RichViewId, RichViewStatus } from "@exodus/contracts/content";
import { RequestId, EntityVersion } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { CommandAdmission } from "../../../../../execution/binding/CommandAdmission.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import {
  formatRichViewWriteFailure,
  validateRichViewWriteInput,
} from "../../../../../content/rich/richContentValidation.ts";
import {
  collectRichUiNodes,
  isRichUiContainerKind,
} from "../../../../../content/rich/richPrimitiveValidation.ts";
import {
  ExodusUiToolName,
  RichContentService,
  type CreateRichViewResult,
} from "../../../../../content/rich/richContentService.ts";

const UiViewReceipt = Schema.Struct({
  viewId: RichViewId,
  status: RichViewStatus,
  sourceVersion: EntityVersion,
  summary: Schema.String,
});
const encodeUiViewReceipt = Schema.encodeEffect(Schema.toCodecJson(UiViewReceipt));
const decodeUiViewReceipt = Schema.decodeUnknownEffect(UiViewReceipt);
const failWrite = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const uiDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Creating a structured view requires a live authorized Bot Run.",
});

const MAX_EXODUS_UI_RECEIPT_BYTES = 200;
const utf8Encoder = new TextEncoder();

function buildUiViewReceipt(created: CreateRichViewResult): {
  readonly viewId: RichViewId;
  readonly status: RichViewStatus;
  readonly sourceVersion: EntityVersion;
  readonly summary: string;
} {
  const { view, degradedComponentIds } = created;
  const allNodes = collectRichUiNodes(view.nodes);
  const leafNodes = allNodes.filter((node) => !isRichUiContainerKind(node[0]));
  const totalCount = leafNodes.length > 0 ? leafNodes.length : allNodes.length;
  const invalidatedNodes = leafNodes.filter((node) => node[0] === "invalidated");
  const blockedCount = degradedComponentIds.length + invalidatedNodes.length;
  const activeCount = Math.max(0, totalCount - blockedCount);
  const blockedIds = [...degradedComponentIds, ...invalidatedNodes.map((node) => node[1].id)];
  const baseReceipt = {
    viewId: view.viewId,
    status: view.status,
    sourceVersion: view.sourceVersion,
    summary: "",
  };
  let summary: string;
  if (blockedCount === 0) {
    summary = `${activeCount} ${activeCount === 1 ? "component" : "components"} ready`;
  } else {
    const label = invalidatedNodes.length === blockedCount ? "invalidated" : "degraded";
    summary = `${activeCount}/${totalCount} ready; ${label}: ${blockedIds.join(",")}`;
  }
  const receiptBytes = (text: string) =>
    utf8Encoder.encode(JSON.stringify({ ...baseReceipt, summary: text })).byteLength;
  if (receiptBytes(summary) <= MAX_EXODUS_UI_RECEIPT_BYTES) {
    return { ...baseReceipt, summary };
  }
  let truncated = summary;
  while (truncated.length > 0 && receiptBytes(`${truncated}…`) > MAX_EXODUS_UI_RECEIPT_BYTES) {
    truncated = truncated.slice(0, -1);
  }
  return {
    ...baseReceipt,
    summary: receiptBytes(`${truncated}…`) <= MAX_EXODUS_UI_RECEIPT_BYTES ? `${truncated}…` : "",
  };
}

const createUiView = Effect.fn("ExodusMcp.createUiView")(function* (input: {
  readonly title: string | null;
  readonly state?: unknown;
  readonly nodes: ReadonlyArray<unknown>;
  readonly savedName?: string | null;
  readonly pinned?: boolean;
  readonly reusable?: boolean;
}) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, ExodusUiToolName);
  if (thread.execution === undefined) return yield* uiDenied;
  const credential = {
    threadId: thread.threadId,
    providerInstanceId: thread.providerInstanceId,
    execution: thread.execution,
  };
  const rich = yield* Effect.serviceOption(RichContentService);
  if (Option.isNone(rich)) return yield* failWrite("Structured views are unavailable.");
  const validated = validateRichViewWriteInput(input);
  if (!validated.ok && validated.error._tag === "invalid_view") {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: formatRichViewWriteFailure(input.nodes, validated.error.reason),
    });
  }
  if (scope.toolCallId === undefined) {
    const created = yield* rich.value.createView({ ...input, credential });
    return buildUiViewReceipt(created);
  }
  const admission = yield* Effect.serviceOption(CommandAdmission);
  if (Option.isNone(admission))
    return yield* failWrite("Structured view receipts are unavailable.");
  // Run identity survives MCP credential renewal and is supplied by the authenticated session.
  const namespace = [
    credential.threadId,
    credential.providerInstanceId,
    credential.execution.runId,
    credential.execution.bindingId,
    credential.execution.bindingGeneration,
  ]
    .map((part) => encodeURIComponent(String(part)))
    .join(":");
  const requestId = RequestId.make(
    `rich-view:${namespace}:${encodeURIComponent(scope.toolCallId)}`,
  );
  const receipt = yield* admission.value.admitInternal<typeof UiViewReceipt.Type>(
    {
      requestId,
      command: "rich_view.create",
      payload: input,
      encodeValue: encodeUiViewReceipt,
    },
    rich.value.createView({ ...input, credential }).pipe(
      Effect.map((created) => ({
        value: buildUiViewReceipt(created),
        changes: [],
        effects: [] as const,
      })),
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    ),
    rich.value
      .authorizeCreateView(credential)
      .pipe(Effect.mapError(() => ({ _tag: "permission_denied" }) as const)),
  );
  if (receipt.outcome.kind === "error") return yield* failWrite("Structured view creation failed.");
  return yield* decodeUiViewReceipt(receipt.outcome.value).pipe(
    Effect.mapError(() => failWrite("Structured view receipt is invalid.")),
  );
});

const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const isCreateViewError = Schema.is(RichViewCreateError);

export const invokeUiView = (input: {
  readonly title?: string | null | undefined;
  readonly state?: unknown;
  readonly nodes: ReadonlyArray<unknown>;
  readonly savedName?: string | null | undefined;
  readonly pinned?: boolean | undefined;
  readonly reusable?: boolean | undefined;
}) =>
  createUiView({
    title: input.title ?? null,
    ...(input.state === undefined ? {} : { state: input.state }),
    nodes: input.nodes,
    ...(input.savedName === undefined ? {} : { savedName: input.savedName }),
    ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
    ...(input.reusable === undefined ? {} : { reusable: input.reusable }),
  }).pipe(
    Effect.mapError((error) => {
      if (isMcpFailure(error)) return error;
      if (error._tag === "request_conflict") {
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "This tool invocation already has different structured view arguments.",
        });
      }
      if (
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        (error._tag === "permission_denied" || error._tag === "binding_invalidated")
      )
        return uiDenied;
      if (isCreateViewError(error) && error._tag === "invalid_view") {
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: formatRichViewWriteFailure(input.nodes, error.reason),
        });
      }
      return failWrite("Structured view creation failed.");
    }),
  );
