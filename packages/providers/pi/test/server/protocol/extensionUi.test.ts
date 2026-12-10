import { assert, describe, it } from "@effect/vitest";
import { ProviderTurnId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";

import {
  applyPiExtensionStatusUpdate,
  buildPiExtensionInteractionRequest,
  encodePiExtensionUiResponse,
  formatPiExtensionError,
  isPiExtensionUiPromptMethod,
  isPiInteractiveExtensionUiEvent,
  matchPiCustomAnswerFollowUpPrefix,
  MAX_EXTENSION_STATUSES,
  parsePiExtensionNotify,
  parsePiExtensionStatusUpdate,
  piApprovalRequestKind,
  piApprovalScopeKey,
  piAskUserSingleSelectQuestion,
  piExtensionDisplayName,
  piExtensionUiResponseRecord,
  piQuestion,
  piUiRequestExpiresAt,
  piUiResponse,
  reconcileCancelledPiExtensionStatuses,
} from "../../../src/server/protocol/extensionUi.ts";

const PROVIDER_TURN_ID = ProviderTurnId.make("provider-turn-ext-ui-test");
const CREATED_AT = DateTime.makeUnsafe(1_700_000_000_000);

describe("Pi extensionUi protocol", () => {
  it("classifies interactive extension UI methods and notification levels", () => {
    for (const method of ["select", "confirm", "input", "editor"] as const) {
      assert.isTrue(isPiExtensionUiPromptMethod(method));
      assert.isTrue(isPiInteractiveExtensionUiEvent({ type: "extension_ui_request", method }));
    }
    assert.isFalse(isPiExtensionUiPromptMethod("notify"));
    assert.isFalse(isPiExtensionUiPromptMethod(undefined));
    assert.isFalse(
      isPiInteractiveExtensionUiEvent({ type: "extension_ui_request", method: "setStatus" }),
    );
    assert.isFalse(isPiInteractiveExtensionUiEvent({ type: "agent_start", method: "confirm" }));

    assert.isNull(parsePiExtensionNotify({ method: "notify", message: "" }));
    assert.deepEqual(parsePiExtensionNotify({ method: "notify", message: "Heads up" }), {
      message: "Heads up",
      level: "info",
    });
    assert.deepEqual(
      parsePiExtensionNotify({ method: "notify", message: "Watch out", notifyType: "warning" }),
      { message: "Watch out", level: "warning" },
    );
    assert.deepEqual(
      parsePiExtensionNotify({ method: "notify", message: "Broken", notifyType: "error" }),
      { message: "Broken", level: "error" },
    );
    assert.deepEqual(
      parsePiExtensionNotify({ method: "notify", message: "Other", notifyType: "toast" }),
      { message: "Other", level: "info" },
    );
  });

  it("derives extension display names and formats extension errors", () => {
    assert.equal(piExtensionDisplayName(undefined), "Pi extension");
    assert.equal(piExtensionDisplayName("/"), "Pi extension");
    assert.equal(piExtensionDisplayName("/ext/guard.ts"), "guard");
    assert.equal(piExtensionDisplayName("/ext/my-ext/index.ts"), "my-ext");
    assert.equal(piExtensionDisplayName("C:\\ext\\win-ext\\index.js"), "win-ext");

    assert.deepEqual(
      formatPiExtensionError({
        extensionPath: "/ext/planner/index.ts",
        event: "tool_call",
        error: `  ${"x".repeat(2_500)}  `,
      }),
      {
        extensionName: "planner",
        message: `planner failed during tool_call.\n\n${"x".repeat(2_000)}`,
      },
    );
    assert.deepEqual(formatPiExtensionError({ error: "   " }), {
      extensionName: "Pi extension",
      message: "Pi extension failed.",
    });
  });

  it("sanitizes extension status updates, enforces capacity, and reconciles vetoed switches", () => {
    assert.isNull(parsePiExtensionStatusUpdate({ statusKey: "" }));
    assert.isNull(parsePiExtensionStatusUpdate({ statusKey: "x".repeat(257), statusText: "ok" }));
    assert.isNull(parsePiExtensionStatusUpdate({ statusKey: "watch", statusText: 42 }));

    const parsed = parsePiExtensionStatusUpdate({
      statusKey: "watch",
      statusText: "\u001b[32mWatching\tfiles\u0007\u001b[0m",
    });
    assert.deepEqual(parsed, { key: "watch", text: "Watching files" });

    assert.deepEqual(parsePiExtensionStatusUpdate({ statusKey: "watch" }), {
      key: "watch",
      text: "",
    });
    assert.equal(
      parsePiExtensionStatusUpdate({ statusKey: "long", statusText: "a".repeat(6_000) })?.text
        .length,
      4096,
    );

    let statuses: Array<{ key: string; text: string }> = [];
    for (let index = 0; index < MAX_EXTENSION_STATUSES; index++) {
      const next = applyPiExtensionStatusUpdate(statuses, {
        key: `k-${index}`,
        text: "ready",
      });
      assert.isNotNull(next);
      statuses = next!;
    }
    assert.isNull(applyPiExtensionStatusUpdate(statuses, { key: "k-0", text: "ready" }));
    assert.isNull(applyPiExtensionStatusUpdate(statuses, { key: "overflow", text: "blocked" }));

    const cleared = applyPiExtensionStatusUpdate(statuses, { key: "k-0", text: "" });
    assert.isNotNull(cleared);
    assert.lengthOf(cleared!, MAX_EXTENSION_STATUSES - 1);
    const replaced = applyPiExtensionStatusUpdate(cleared!, { key: "overflow", text: "allowed" });
    assert.isNotNull(replaced);
    assert.lengthOf(replaced!, MAX_EXTENSION_STATUSES);

    const restored = reconcileCancelledPiExtensionStatuses(
      [
        { key: "watch", text: "Watching" },
        { key: "lint", text: "Lint clean" },
      ],
      new Set(["watch"]),
      [{ key: "startup", text: "Fresh" }],
    );
    assert.deepEqual(restored, [
      { key: "lint", text: "Lint clean" },
      { key: "startup", text: "Fresh" },
    ]);
    assert.isNull(
      reconcileCancelledPiExtensionStatuses([{ key: "watch", text: "Watching" }], new Set(), [
        { key: "watch", text: "Watching" },
      ]),
    );
  });

  it("maps approval request kinds, disambiguates approval keys, and resolves expiration", () => {
    assert.equal(piApprovalRequestKind("Allow edit?"), "file-change");
    assert.equal(piApprovalRequestKind("Allow write?"), "file-change");
    assert.equal(piApprovalRequestKind("Allow bash?"), "command");
    assert.equal(piApprovalRequestKind("Trust project?"), "command");

    assert.notEqual(
      piApprovalScopeKey({ title: "ab", message: "c" }),
      piApprovalScopeKey({ title: "a", message: "bc" }),
    );
    assert.equal(piApprovalScopeKey({}), "0:");

    assert.isNull(piUiRequestExpiresAt({}, CREATED_AT));
    assert.isNull(piUiRequestExpiresAt({ timeout: 0 }, CREATED_AT));
    assert.equal(piUiRequestExpiresAt({ timeout: -50 }, CREATED_AT), 1_700_000_000_000);
    assert.equal(piUiRequestExpiresAt({ timeout: 2500 }, CREATED_AT), 1_700_000_002_500);
  });

  it("translates select, input, and editor dialogs into structured questions", () => {
    assert.deepEqual(
      piQuestion("q-select", "select", "Pick release", {
        options: ["stable", "", 123],
      }),
      {
        id: "q-select",
        header: "Question",
        question: "Pick release",
        options: [
          { label: "stable", description: "stable", value: "stable" },
          { label: "Empty value", description: "Empty value", value: "" },
        ],
      },
    );

    assert.deepEqual(piQuestion("q-input", "input", "   ", { placeholder: "" }), {
      id: "q-input",
      header: "Question",
      question: "Question",
      options: [
        {
          label: "Submit empty value",
          description: "Send an empty string to the extension.",
          value: "",
        },
      ],
    });

    assert.deepEqual(piQuestion("q-input-ph", "input", "Name", { placeholder: "Your name" }), {
      id: "q-input-ph",
      header: "Name",
      question: "Your name",
      options: [
        {
          label: "Submit empty value",
          description: "Send an empty string to the extension.",
          value: "",
        },
      ],
    });

    assert.deepEqual(
      piQuestion("q-editor", "editor", "Commit message", { prefill: "  initial\n" }),
      {
        id: "q-editor",
        header: "Question",
        question: "Commit message",
        initialAnswer: "  initial\n",
        options: [],
      },
    );
  });

  it("reconstructs ask_user_question single-select prompts and routes custom follow-up inputs", () => {
    const toolArgs = new Map<string, unknown>([
      [
        "ask-1",
        {
          questions: JSON.stringify([
            {
              header: "Area",
              question: "Which area?\r\nPlease pick one.",
              multiSelect: false,
              options: JSON.stringify([
                {
                  label: "Docker",
                  description: "Compose setup",
                  preview: "services:\r\n  web: {}",
                },
                { label: "HA", description: "Automations" },
              ]),
            },
            {
              header: "Multi",
              question: "Ignored multi",
              multiSelect: true,
              options: [{ label: "A", description: "B" }],
            },
          ]),
        },
      ],
    ]);

    const lines = ["1. Docker — Compose setup", "2. HA — Automations", "3. Type something."];
    const title =
      "[Area] Which area?\nPlease pick one.\n\n--- 1. Docker preview ---\nservices:\n  web: {}";
    const matched = piAskUserSingleSelectQuestion("ui-ask", title, { options: lines }, toolArgs);
    assert.isDefined(matched);
    assert.deepEqual(matched?.question, {
      id: "ui-ask",
      header: "Area",
      question: "Which area?\nPlease pick one.\n\n--- 1. Docker preview ---\nservices:\n  web: {}",
      options: [
        { label: "Docker", description: "Compose setup", value: "1. Docker — Compose setup" },
        { label: "HA", description: "Automations", value: "2. HA — Automations" },
      ],
    });

    const prefix = matched!.customAnswerRoute.followUpTitlePrefix;
    assert.equal(
      matchPiCustomAnswerFollowUpPrefix(
        "input",
        { title: `${prefix}Type your answer:`, placeholder: "" },
        [prefix],
      ),
      prefix,
    );
    assert.isUndefined(
      matchPiCustomAnswerFollowUpPrefix(
        "input",
        { title: `${prefix}Enter numbers:`, placeholder: "1,2" },
        [prefix],
      ),
    );
    assert.isUndefined(
      matchPiCustomAnswerFollowUpPrefix(
        "select",
        { title: `${prefix}Type your answer:`, placeholder: "" },
        [prefix],
      ),
    );

    assert.isUndefined(
      piAskUserSingleSelectQuestion(
        "ui-bad",
        "[Multi] Ignored multi",
        { options: ["1. A — B", "2. Type something."] },
        toolArgs,
      ),
    );
    assert.isUndefined(
      piAskUserSingleSelectQuestion(
        "ui-mismatch",
        title,
        { options: ["1. Docker — Other", "2. HA — Automations", "3. Type something."] },
        toolArgs,
      ),
    );
  });

  it("builds normalized interactions and encodes approval, option, custom-answer, and cancel responses", () => {
    const confirmPrompt = buildPiExtensionInteractionRequest({
      method: "confirm",
      nativeRequestId: "ui-confirm",
      event: { title: "Allow edit?", message: "Edit foo.ts", timeout: 5_000 },
      approvalKey: piApprovalScopeKey({ title: "Allow edit?", message: "Edit foo.ts" }),
      turnId: PROVIDER_TURN_ID,
      createdAt: CREATED_AT,
    });
    assert.equal(confirmPrompt.event.kind, "confirm");
    assert.equal(confirmPrompt.expiresAt, 1_700_000_005_000);
    assert.equal(confirmPrompt.event.requestId, "ui-confirm");
    assert.equal(confirmPrompt.event.approvalKind, "file-change");
    assert.equal(confirmPrompt.event.message, "Edit foo.ts");
    assert.isTrue(confirmPrompt.event.requiresResponse);

    assert.deepEqual(piUiResponse(confirmPrompt, "accept", undefined), { confirmed: true });
    assert.deepEqual(piUiResponse(confirmPrompt, "acceptForSession", undefined), {
      confirmed: true,
    });
    assert.deepEqual(piUiResponse(confirmPrompt, "decline", undefined), { confirmed: false });
    assert.deepEqual(piUiResponse(confirmPrompt, "cancel", undefined), { cancelled: true });

    const toolArgs = new Map<string, unknown>([
      [
        "ask-1",
        {
          questions: [
            {
              question: "Replicas?",
              options: [
                { label: "One", description: "Single" },
                { label: "Three", description: "Cluster" },
              ],
            },
          ],
        },
      ],
    ]);
    const selectPrompt = buildPiExtensionInteractionRequest({
      method: "select",
      nativeRequestId: "ui-select",
      event: {
        title: "Replicas?",
        options: ["1. One — Single", "2. Three — Cluster", "3. Type something."],
      },
      approvalKey: "9:Replicas?",
      createdAt: CREATED_AT,
      toolArgs,
    });

    assert.deepEqual(
      encodePiExtensionUiResponse(selectPrompt, undefined, { "ui-select": "1. One — Single" }),
      {
        record: {
          type: "extension_ui_response",
          id: "ui-select",
          value: "1. One — Single",
        },
      },
    );
    assert.deepEqual(encodePiExtensionUiResponse(selectPrompt, undefined, { "ui-select": "5" }), {
      record: {
        type: "extension_ui_response",
        id: "ui-select",
        value: "3. Type something.",
      },
      customAnswerFollowUp: {
        titlePrefix: "Replicas?\n\n1. One — Single\n2. Three — Cluster\n\n",
        value: "5",
      },
    });
    assert.deepEqual(encodePiExtensionUiResponse(selectPrompt, undefined, {}), {
      record: {
        type: "extension_ui_response",
        id: "ui-select",
        cancelled: true,
      },
    });
    assert.deepEqual(piExtensionUiResponseRecord("ui-raw", { value: "" }), {
      type: "extension_ui_response",
      id: "ui-raw",
      value: "",
    });
  });
});
