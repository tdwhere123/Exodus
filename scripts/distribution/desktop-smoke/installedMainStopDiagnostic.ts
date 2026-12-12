// @effect-diagnostics nodeBuiltinImport:off -- Read a disposable native smoke fixture on failure.
import * as NodeSqlite from "node:sqlite";
import type { Page } from "playwright-core";

const allowedErrors = [
  "request_conflict",
  "version_conflict",
  "configuration_unavailable",
  "target_invalidated",
  "internal_fault",
  "unknown_outcome",
  "permission_denied",
] as const;

function known(value: unknown, allowed: readonly string[]) {
  if (value == null) return "absent";
  return typeof value === "string" && allowed.includes(value) ? value : "other";
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function visitPackets(frame: string, visit: (packet: Record<string, unknown>) => void) {
  if (frame.length > 64 * 1024) return;
  try {
    const data: unknown = JSON.parse(frame);
    for (const value of Array.isArray(data) ? data : [data]) {
      const packet = object(value);
      if (packet !== undefined) visit(packet);
    }
  } catch {
    // This is passive and may also see non-RPC WebSocket traffic.
  }
}

function readAdmission(databasePath: string, conversationId: string, requestId: string | null) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 750 });
  try {
    db.exec("BEGIN");
    const pause = db
      .prepare(
        `SELECT t.payload_json ->> '$.queuePause.version' AS version,
          t.payload_json ->> '$.queuePause.hold.steerClear.status' AS steerClear
         FROM exodus_current_bindings c
         JOIN exodus_execution_bindings b ON c.binding_id=b.binding_id
         JOIN orchestration_v2_projection_threads t ON t.thread_id=b.thread_id
         WHERE c.conversation_id=?`,
      )
      .get(conversationId);
    const admission =
      requestId === null
        ? undefined
        : db
            .prepare(
              `SELECT r.outcome_json ->> '$.kind' AS receipt,
            r.outcome_json ->> '$.error._tag' AS error,
            o.status AS effect, o.outcome_code AS effectOutcome, n.status AS native,
            n.error IS NOT NULL AS nativeRejectionDetail
           FROM exodus_command_receipts r
           LEFT JOIN orchestration_v2_effect_outbox o
             ON o.command_id = 'server:exodus:receipt:' || r.receipt_id
           LEFT JOIN json_each(r.native_commands_json) ref ON true
           LEFT JOIN orchestration_command_receipts n ON n.command_id = ref.value ->> '$.commandId'
           WHERE r.request_id=? AND r.command='main.send'
           ORDER BY o.effect_id, n.command_id LIMIT 1`,
            )
            .get(requestId);
    return {
      pauseVersion: typeof pause?.version === "number" ? pause.version : null,
      steerClear: known(pause?.steerClear, ["pending", "returning", "reconciled", "unknown"]),
      receipt: known(admission?.receipt, ["success", "error"]),
      error: known(admission?.error, allowedErrors),
      effect: known(admission?.effect, ["pending", "running", "succeeded", "failed", "cancelled"]),
      effectOutcome: known(admission?.effectOutcome, [
        "succeeded",
        "denied",
        "failed",
        "cancelled",
        "unreadable",
        "unknown_native_effect",
      ]),
      native: known(admission?.native, ["accepted", "rejected"]),
      nativeRejectionDetail: admission?.nativeRejectionDetail === 1,
    };
  } finally {
    db.close();
  }
}

export function createMainStopDiagnostic(
  nextPrompt: string,
  {
    databasePath,
    conversationId,
  }: { readonly databasePath: string; readonly conversationId: string },
) {
  let observer: "unavailable" | "attached" | "saw_rpc" = "unavailable";
  let sends = 0;
  let requestId: string | null = null;
  let correlation: readonly [connection: string, request: string] | undefined;
  let response = "absent";
  return {
    async observe(page: Page) {
      try {
        const session = await page.context().newCDPSession(page);
        session.on("Network.webSocketFrameSent", (event) => {
          visitPackets(event.response.payloadData, (packet) => {
            if (packet._tag !== "Request" || typeof packet.tag !== "string") return;
            observer = "saw_rpc";
            const envelope = object(packet.payload);
            if (
              packet.tag !== "exodus.command.dispatch" ||
              typeof packet.id !== "string" ||
              envelope?.command !== "main.send" ||
              object(envelope.payload)?.text !== nextPrompt ||
              typeof envelope.requestId !== "string"
            )
              return;
            sends = Math.min(sends + 1, 2);
            if (sends !== 1) return;
            requestId = envelope.requestId;
            correlation = [event.requestId, packet.id];
          });
        });
        session.on("Network.webSocketFrameReceived", (event) => {
          visitPackets(event.response.payloadData, (packet) => {
            if (
              packet._tag !== "Exit" ||
              correlation?.[0] !== event.requestId ||
              correlation[1] !== packet.requestId
            )
              return;
            const exit = object(packet.exit);
            const outcome = object(object(exit?.value)?.outcome);
            response =
              exit?._tag === "Failure" ? "rpc_failure" : known(outcome?.kind, ["success", "error"]);
          });
        });
        await session.send("Network.enable");
        if (observer !== "saw_rpc") observer = "attached";
      } catch {
        // Missing CDP coverage must not fail the original installed journey.
      }
    },
    async read(page: Page, error: unknown) {
      const failure = known(error instanceof Error ? error.name : undefined, [
        "TimeoutError",
        "AssertionError",
        "Error",
      ]);
      const admission = (() => {
        try {
          return readAdmission(databasePath, conversationId, requestId);
        } catch {
          return "unavailable";
        }
      })();
      const composer = await page
        .locator('[data-slot="exodus-composer"][data-target-kind="main"]')
        .evaluateAll(([root], expected) => {
          const input = root?.querySelector('[data-slot="composer-input"]');
          const text =
            input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement
              ? input.value
              : input?.textContent;
          const status = root
            ?.querySelector('[data-slot="composer-send-status"]')
            ?.getAttribute("data-status");
          const resume = Array.from(root?.querySelectorAll("button") ?? []).find(
            (button) => button.textContent?.trim() === "Resume & send",
          );
          return {
            mainMounted: root !== undefined,
            draftMatches: text === expected,
            sendStatus:
              status === "sending" ||
              status === "queued" ||
              status === "unknown" ||
              status === "error"
                ? status
                : "absent",
            resume: resume === undefined ? "absent" : resume.disabled ? "disabled" : "enabled",
          };
        }, nextPrompt)
        .catch(() => "unavailable");
      return {
        failure,
        composer,
        observer,
        sends: ["zero", "one", "many"][sends],
        response,
        admission,
      };
    },
  };
}
