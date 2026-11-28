import * as NodeUtil from "node:util";
import {
  ProviderDriverKind,
  type NodeId,
  type ProviderSessionId,
  type ProviderThreadId,
  type ProviderTurnId,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderRef,
  OrchestrationV2ProviderSession,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
  ProviderApprovalDecision,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Predicate from "effect/Predicate";

import { PI_FILE_CHANGE_TOOLS } from "./mcpExtensionSource.ts";
import {
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
  type PiRpcRecord,
} from "./rpc.ts";

const PI_DRIVER_KIND = ProviderDriverKind.make("pi");

export const MAX_EXTENSION_STATUSES = 32;
const MAX_EXTENSION_STATUS_KEY_LENGTH = 256;
const MAX_EXTENSION_STATUS_TEXT_LENGTH = 4096;
const MAX_EXTENSION_ERROR_DETAIL_CHARS = 2_000;

export type PiExtensionUiPromptMethod = "select" | "confirm" | "input" | "editor";

export type PiExtensionStatus = NonNullable<
  OrchestrationV2ProviderSession["extensionStatuses"]
>[number];

export interface PiExtensionNotify {
  readonly message: string;
  readonly level: "info" | "warning" | "error";
}

export interface PiExtensionErrorNotice {
  readonly extensionName: string;
  readonly message: string;
}

/**
 * The ask_user_question extension misreads typed text sent as a select value, so a custom answer
 * picks the select's last "Type something." line and answers the input dialog that follows.
 */
export interface PiCustomAnswerRoute {
  readonly lines: ReadonlyArray<unknown>;
  readonly sentinel: string;
  readonly followUpTitlePrefix: string;
}

export interface PiExtensionUiPromptTarget {
  readonly nativeRequestId: string;
  readonly method: PiExtensionUiPromptMethod;
  readonly questionId: string;
  readonly customAnswerRoute: PiCustomAnswerRoute | undefined;
}

export interface BuildPiUiPromptInput {
  readonly method: PiExtensionUiPromptMethod;
  readonly nativeRequestId: string;
  readonly event: PiRpcRecord;
  readonly approvalKey: string;
  readonly requestId: RuntimeRequestId;
  readonly nodeId: NodeId;
  readonly turnItemId: TurnItemId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly rootNodeId: NodeId | null;
  readonly providerSessionId: ProviderSessionId;
  readonly providerThreadId: ProviderThreadId | null;
  readonly providerTurnId: ProviderTurnId | null;
  readonly ordinal: number;
  readonly createdAt: DateTime.Utc;
  readonly toolArgs?: ReadonlyMap<string, unknown> | undefined;
}

export interface PiBuiltUiPrompt extends PiExtensionUiPromptTarget {
  readonly approvalKey: string;
  readonly expiresAt: number | null;
  readonly runtimeRequest: OrchestrationV2RuntimeRequest;
  readonly node: OrchestrationV2ExecutionNode;
  readonly turnItem: OrchestrationV2TurnItem;
}

export interface PiEncodedUiResponse {
  readonly record: PiRpcRecord;
  readonly customAnswerFollowUp?: {
    readonly titlePrefix: string;
    readonly value: string;
  };
}

function providerRef(
  nativeId: string,
  strength: "strong" | "weak" = "strong",
): OrchestrationV2ProviderRef {
  return { driver: PI_DRIVER_KIND, nativeId, strength };
}

export function isPiExtensionUiPromptMethod(
  method: string | undefined,
): method is PiExtensionUiPromptMethod {
  return method === "select" || method === "confirm" || method === "input" || method === "editor";
}

export function isPiInteractiveExtensionUiEvent(event: PiRpcRecord): boolean {
  return (
    event["type"] === "extension_ui_request" &&
    isPiExtensionUiPromptMethod(recordString(event, "method"))
  );
}

export function parsePiExtensionNotify(event: PiRpcRecord): PiExtensionNotify | null {
  const message = recordString(event, "message") ?? "";
  if (message.length === 0) return null;
  const notifyType = recordString(event, "notifyType");
  return {
    message,
    level: notifyType === "warning" || notifyType === "error" ? notifyType : "info",
  };
}

export function piExtensionDisplayName(extensionPath: string | undefined): string {
  if (extensionPath === undefined) return "Pi extension";
  const segments = extensionPath.replace(/\\/g, "/").split("/").filter(Boolean);
  const fileName = segments.at(-1)?.replace(/\.[^.]+$/, "") ?? "";
  // Pi loads a directory extension from its index file; the folder names it.
  const name = fileName === "index" ? (segments.at(-2) ?? fileName) : fileName;
  return name.length === 0 ? "Pi extension" : name;
}

export function formatPiExtensionError(event: PiRpcRecord): PiExtensionErrorNotice {
  const extensionName = piExtensionDisplayName(recordString(event, "extensionPath"));
  const extensionEvent = recordString(event, "event");
  const detail = recordString(event, "error")?.trim();
  const message = [
    `${extensionName} failed${extensionEvent === undefined ? "" : ` during ${extensionEvent}`}.`,
    detail === undefined || detail.length === 0
      ? undefined
      : detail.slice(0, MAX_EXTENSION_ERROR_DETAIL_CHARS),
  ]
    .filter((part): part is string => part !== undefined)
    .join("\n\n");
  return { extensionName, message };
}

export function parsePiExtensionStatusUpdate(event: PiRpcRecord): PiExtensionStatus | null {
  const key = recordString(event, "statusKey");
  const rawText = recordField(event, "statusText");
  if (
    key === undefined ||
    key.trim().length === 0 ||
    key.length > MAX_EXTENSION_STATUS_KEY_LENGTH ||
    (rawText !== undefined && typeof rawText !== "string")
  ) {
    return null;
  }
  const text =
    typeof rawText === "string"
      ? NodeUtil.stripVTControlCharacters(rawText.slice(0, MAX_EXTENSION_STATUS_TEXT_LENGTH * 4))
          .replaceAll(/\p{Cc}/gu, " ")
          .trim()
          .slice(0, MAX_EXTENSION_STATUS_TEXT_LENGTH)
      : "";
  return { key, text };
}

export function applyPiExtensionStatusUpdate(
  statuses: ReadonlyArray<PiExtensionStatus>,
  update: PiExtensionStatus,
): Array<PiExtensionStatus> | null {
  const index = statuses.findIndex((status) => status.key === update.key);
  if (
    index < 0
      ? update.text.length === 0 || statuses.length >= MAX_EXTENSION_STATUSES
      : statuses[index]?.text === update.text
  ) {
    return null;
  }
  return update.text.length === 0
    ? statuses.filter((status) => status.key !== update.key)
    : index < 0
      ? [...statuses, update]
      : statuses.map((status) => (status.key === update.key ? update : status));
}

export function reconcileCancelledPiExtensionStatuses(
  previous: ReadonlyArray<PiExtensionStatus>,
  touched: ReadonlySet<string>,
  current: ReadonlyArray<PiExtensionStatus>,
): Array<PiExtensionStatus> | null {
  // A veto keeps the old session. Preserve updates and clears from its lifecycle hooks.
  const restored = previous.flatMap((status) => {
    if (!touched.has(status.key)) return [status];
    const updated = current.find((candidate) => candidate.key === status.key);
    return updated === undefined ? [] : [updated];
  });
  restored.push(...current.filter((status) => !previous.some((prev) => prev.key === status.key)));
  const statuses = restored.slice(0, MAX_EXTENSION_STATUSES);
  if (
    statuses.length === current.length &&
    statuses.every(
      (status, index) => status.key === current[index]?.key && status.text === current[index]?.text,
    )
  ) {
    return null;
  }
  return statuses;
}

export function piApprovalRequestKind(title: string): "command" | "file-change" {
  const toolName = /^Allow (\S+)\?$/.exec(title)?.[1];
  return toolName !== undefined &&
    (PI_FILE_CHANGE_TOOLS as ReadonlyArray<string>).includes(toolName)
    ? "file-change"
    : "command";
}

export function piApprovalScopeKey(event: PiRpcRecord): string {
  const title = recordString(event, "title") ?? "";
  const message = recordString(event, "message") ?? "";
  return `${title.length}:${title}${message}`;
}

export function piUiRequestExpiresAt(event: PiRpcRecord, createdAt: DateTime.Utc): number | null {
  const timeout = recordNumber(event, "timeout");
  // Pi treats zero as no timeout and negative durations as immediate expiry.
  return timeout === undefined || timeout === 0
    ? null
    : DateTime.toEpochMillis(createdAt) + Math.max(0, timeout);
}

export function piQuestion(
  questionId: string,
  method: "select" | "input" | "editor",
  title: string,
  event: PiRpcRecord,
): OrchestrationV2UserInputQuestion {
  const options =
    method === "select" && Array.isArray(event["options"])
      ? event["options"]
          .filter((option): option is string => typeof option === "string")
          .map((option) => ({
            label: option || "Empty value",
            description: option || "Empty value",
            value: option,
          }))
      : method === "editor"
        ? []
        : [
            {
              label: "Submit empty value",
              description: "Send an empty string to the extension.",
              value: "",
            },
          ];
  // Pi's select and editor dialogs carry only a title, so show it once, as the question.
  // Extensions may send a blank placeholder, which is not a valid question.
  const detail = [recordString(event, "message"), recordString(event, "placeholder")].find(
    (text) => text !== undefined && text.trim().length > 0,
  );
  const questionTitle = title.trim() ? title : "Question";
  return {
    id: questionId,
    header: detail === undefined ? "Question" : questionTitle,
    question: detail ?? questionTitle,
    ...(method === "editor" ? { initialAnswer: recordString(event, "prefill") ?? "" } : {}),
    options,
  };
}

/** The extension normalizes line terminators in each question field before building the dialog. */
const rpivField = (input: unknown, key: string) =>
  recordString(input, key)?.replace(/\r\n/g, "\n").replace(/\r/g, "");

const rpivOptionLine = (option: unknown, index: number) =>
  // oxlint-disable-next-line exodus/no-em-dash-copy -- Matches the extension's option line format.
  `${index + 1}. ${rpivField(option, "label")} — ${rpivField(option, "description")}`;

/** The extension folds option previews into the select title, the only place clients show them. */
const rpivPreviewBlock = (options: ReadonlyArray<unknown>) => {
  const blocks = options.flatMap((option, index) => {
    const preview = rpivField(option, "preview");
    return preview
      ? [`--- ${index + 1}. ${rpivField(option, "label")} preview ---\n${preview.slice(0, 600)}`]
      : [];
  });
  return blocks.length > 0 ? `\n\n${blocks.join("\n\n")}` : "";
};

/** Mirrors the extension's `prepareQuestionArguments`: some models JSON-encode nested args. */
const rpivDecoded = (value: unknown, isShape: (parsed: unknown) => boolean) => {
  if (typeof value !== "string") return value;
  try {
    const parsed: unknown = JSON.parse(value);
    return isShape(parsed) ? parsed : value;
  } catch {
    return value;
  }
};

/**
 * @juicesharp/rpiv-ask-user-question asks a single-select question over RPC as a select of
 * "N. label — description" lines plus a trailing "Type something." entry. Rebuild the question
 * from the tool call's arguments; each option answers with its original line, which the extension
 * maps back to that option.
 */
export function piAskUserSingleSelectQuestion(
  questionId: string,
  title: string,
  event: PiRpcRecord,
  toolArgs: ReadonlyMap<string, unknown>,
):
  | { question: OrchestrationV2UserInputQuestion; customAnswerRoute: PiCustomAnswerRoute }
  | undefined {
  const lines = event["options"];
  if (!Array.isArray(lines) || lines.length < 2) return undefined;
  const sentinel = lines.at(-1);
  if (typeof sentinel !== "string") return undefined;
  for (const args of toolArgs.values()) {
    const questions = rpivDecoded(recordField(args, "questions"), Array.isArray);
    if (!Array.isArray(questions)) continue;
    for (const entry of questions) {
      const question = rpivDecoded(entry, Predicate.isObject);
      const text = rpivField(question, "question");
      const header = rpivField(question, "header");
      if (recordField(question, "multiSelect") === true || !text?.trim()) continue;
      const prefix = header ? `[${header}] ` : "";
      if (!title.startsWith(`${prefix}${text}`)) continue;
      const encodedOptions = rpivDecoded(recordField(question, "options"), Array.isArray);
      if (!Array.isArray(encodedOptions) || encodedOptions.length !== lines.length - 1) continue;
      const options = encodedOptions.map((option) => rpivDecoded(option, Predicate.isObject));
      const body = `${text}${rpivPreviewBlock(options)}`;
      if (title !== `${prefix}${body}`) continue;
      if (!options.every((option, index) => lines[index] === rpivOptionLine(option, index))) {
        continue;
      }
      return {
        question: {
          id: questionId,
          header: header?.trim() || "Question",
          question: body.trim(),
          options: options.map((option, index) => {
            const label = rpivField(option, "label")?.trim() || `Option ${index + 1}`;
            return {
              label,
              description: rpivField(option, "description")?.trim() || label,
              value: rpivOptionLine(option, index),
            };
          }),
        },
        // The follow-up repeats the option lines; only its trailing instruction is localized.
        customAnswerRoute: {
          lines,
          sentinel,
          followUpTitlePrefix: `${prefix}${text}\n\n${lines.slice(0, -1).join("\n")}\n\n`,
        },
      };
    }
  }
  return undefined;
}

export function matchPiCustomAnswerFollowUpPrefix(
  method: PiExtensionUiPromptMethod,
  event: PiRpcRecord,
  prefixes: Iterable<string>,
): string | undefined {
  // The extension's follow-up input has an empty placeholder; its multi-select input does not.
  if (method !== "input" || event["placeholder"] !== "") return undefined;
  const inputTitle = recordString(event, "title") ?? "";
  let longest: string | undefined;
  for (const prefix of prefixes) {
    if (inputTitle.startsWith(prefix) && prefix.length > (longest?.length ?? -1)) {
      longest = prefix;
    }
  }
  return longest;
}

export function buildPiExtensionUiPrompt(input: BuildPiUiPromptInput): PiBuiltUiPrompt {
  const { method, nativeRequestId, event, requestId, nodeId, createdAt } = input;
  const nativeRef = providerRef(nativeRequestId);
  const title = recordString(event, "title") ?? method;
  const isConfirm = method === "confirm";
  const askUser =
    method === "select" && input.toolArgs !== undefined
      ? piAskUserSingleSelectQuestion(nativeRequestId, title, event, input.toolArgs)
      : undefined;
  const commonFields = {
    threadId: input.threadId,
    runId: input.runId,
    providerThreadId: input.providerThreadId,
    providerTurnId: input.providerTurnId,
  };
  const itemBase = {
    ...commonFields,
    id: input.turnItemId,
    nodeId,
    nativeItemRef: nativeRef,
    parentItemId: null,
    ordinal: input.ordinal,
    status: "waiting" as const,
    title,
    startedAt: createdAt,
    completedAt: null,
    updatedAt: createdAt,
  };
  return {
    nativeRequestId,
    method,
    questionId: nativeRequestId,
    approvalKey: input.approvalKey,
    expiresAt: piUiRequestExpiresAt(event, createdAt),
    customAnswerRoute: askUser?.customAnswerRoute,
    runtimeRequest: {
      id: requestId,
      nodeId,
      providerTurnId: input.providerTurnId,
      nativeRequestRef: nativeRef,
      kind: isConfirm ? "command" : "user_input",
      status: "pending",
      responseCapability: { type: "live", providerSessionId: input.providerSessionId },
      createdAt,
      resolvedAt: null,
    },
    node: {
      ...commonFields,
      id: nodeId,
      parentNodeId: input.rootNodeId,
      rootNodeId: input.rootNodeId ?? nodeId,
      kind: isConfirm ? "approval_request" : "user_input_request",
      status: "waiting",
      countsForRun: false,
      nativeItemRef: nativeRef,
      runtimeRequestId: requestId,
      checkpointScopeId: null,
      startedAt: createdAt,
      completedAt: null,
    },
    turnItem: isConfirm
      ? {
          ...itemBase,
          type: "approval_request",
          requestId,
          requestKind: piApprovalRequestKind(title),
          prompt: recordString(event, "message") ?? title,
        }
      : {
          ...itemBase,
          type: "user_input_request",
          requestId,
          questions: [askUser?.question ?? piQuestion(nativeRequestId, method, title, event)],
        },
  };
}

export function piUiResponse(
  pending: Pick<PiExtensionUiPromptTarget, "method" | "questionId">,
  decision: ProviderApprovalDecision | undefined,
  answers: Record<string, unknown> | undefined,
): PiRpcRecord {
  if (pending.method === "confirm") {
    if (decision === "accept" || decision === "acceptForSession") return { confirmed: true };
    if (decision === "decline") return { confirmed: false };
    return { cancelled: true };
  }
  const answer = answers?.[pending.questionId];
  // RPC distinguishes empty dialog values from cancellation (undefined).
  if (typeof answer === "string") return { value: answer };
  return { cancelled: true };
}

export function piExtensionUiResponseRecord(
  nativeRequestId: string,
  payload: PiRpcRecord,
): PiRpcRecord {
  return {
    type: "extension_ui_response",
    id: nativeRequestId,
    ...payload,
  };
}

export function encodePiExtensionUiResponse(
  pending: PiExtensionUiPromptTarget,
  decision: ProviderApprovalDecision | undefined,
  answers: Record<string, unknown> | undefined,
): PiEncodedUiResponse {
  let payload = piUiResponse(pending, decision, answers);
  const route = pending.customAnswerRoute;
  let customAnswerFollowUp: { readonly titlePrefix: string; readonly value: string } | undefined;
  if (
    route !== undefined &&
    typeof payload["value"] === "string" &&
    payload["value"].trim().length > 0 &&
    !route.lines.includes(payload["value"])
  ) {
    customAnswerFollowUp = {
      titlePrefix: route.followUpTitlePrefix,
      value: payload["value"],
    };
    payload = { value: route.sentinel };
  }
  return {
    record: piExtensionUiResponseRecord(pending.nativeRequestId, payload),
    ...(customAnswerFollowUp === undefined ? {} : { customAnswerFollowUp }),
  };
}
