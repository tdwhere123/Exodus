// @effect-diagnostics nodeBuiltinImport:off -- verifies interactive stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import {
  displayableSubmittedFormValues,
  RichActionId,
  RichComponentId,
  RichViewId,
  type RichChoiceChecklistComponent,
  type RichFormComponent,
  type RichOptionCompareComponent,
  type RichViewActionReceipt,
} from "@exodus/contracts/content";
import { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { classifyRichActionError } from "~/domains/conversation/rich-content/actions/richActionErrors";
import {
  INTERACTIVE_COMPONENT_RENDERERS,
  RichChoiceChecklistCard,
  RichFormCard,
  RichOptionCompareCard,
  buildChoiceActionSubmission,
  buildFormActionSubmission,
  executeRichServerAction,
  resolveInitialChoiceOptionIds,
  resolveInitialFormValues,
  toggleChoiceOptionId,
  validateRichFormClientFields,
} from "~/domains/conversation/rich-content/actions/RichInteractiveComponents";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const VIEW_ID = RichViewId.make("view-act-1");
const ACTION_ID = RichActionId.make("act-1");
const REQUEST_ID = RequestId.make("req-1");
const SOURCE_VERSION = EntityVersion.make(2);
const ACCEPTED_AT = "2026-11-30T10:00:00.000Z" as RichViewActionReceipt["acceptedAt"];

const CHECKLIST_COMPONENT: RichChoiceChecklistComponent = {
  kind: "choice_checklist",
  componentId: RichComponentId.make("choice-1"),
  title: "Deployment strategy",
  prompt: "Choose how to roll out the migration.",
  selectionMode: "multiple",
  minSelections: 1,
  maxSelections: 2,
  allowContinue: true,
  submitLabel: "Confirm plan",
  options: [
    {
      optionId: "canary",
      label: "Canary rollout",
      description: "5% traffic first",
      selected: true,
    },
    { optionId: "wal", label: "Enable WAL", description: "Better read concurrency" },
    { optionId: "legacy", label: "Legacy mode", disabled: true },
  ],
};

const FORM_COMPONENT: RichFormComponent = {
  kind: "form",
  componentId: RichComponentId.make("form-1"),
  title: "Worker tuning",
  submitLabel: "Apply settings",
  fields: [
    {
      name: "branchName",
      label: "Target branch",
      fieldKind: "text",
      required: true,
      minLength: 2,
      maxLength: 64,
      placeholder: "main",
      helpText: "Branch to apply settings to.",
    },
    {
      name: "notes",
      label: "Rollout notes",
      fieldKind: "text",
      maxLength: 500,
    },
    {
      name: "workers",
      label: "Worker count",
      fieldKind: "number",
      required: true,
      min: 1,
      max: 8,
      defaultValue: 2,
    },
    {
      name: "strict",
      label: "Strict checks",
      fieldKind: "toggle",
      defaultValue: true,
    },
    {
      name: "profile",
      label: "Execution profile",
      fieldKind: "select",
      required: true,
      options: [
        { value: "fast", label: "Fast" },
        { value: "safe", label: "Safe" },
      ],
      defaultValue: "safe",
    },
    {
      name: "threshold",
      label: "Confidence threshold",
      fieldKind: "range",
      min: 0,
      max: 100,
      step: 5,
      defaultValue: 80,
    },
  ],
};

describe("classifyRichActionError 4 distinct server error classes", () => {
  it.each([
    [
      "invalidated_or_expired",
      { _tag: "view_invalidated", viewId: VIEW_ID, reason: "project_grant_revoked" },
      "reload",
      true,
      "Project access revoked",
    ],
    [
      "invalidated_or_expired",
      {
        _tag: "target_invalidated",
        detail: { _tag: "rich_view_invalidated", viewId: VIEW_ID, reason: "author_bot_deleted" },
      },
      "reload",
      true,
      "Author Bot unavailable",
    ],
    [
      "unauthorized",
      { _tag: "permission_denied", viewId: VIEW_ID, reason: "room_membership_denied" },
      "permission_denied",
      false,
      "Permission denied",
    ],
    [
      "unauthorized",
      {
        _tag: "permission_denied",
        detail: {
          _tag: "rich_view_permission_denied",
          viewId: VIEW_ID,
          reason: "source_scope_denied",
        },
      },
      "permission_denied",
      false,
      "Permission denied",
    ],
    [
      "version_conflict",
      { _tag: "version_conflict", viewId: VIEW_ID, expectedVersion: 4, actualVersion: 2 },
      "reload",
      true,
      "View version conflict",
    ],
    [
      "duplicate",
      { _tag: "duplicate_action", actionId: ACTION_ID, viewId: VIEW_ID },
      "already_applied",
      false,
      "Action already applied",
    ],
    [
      "duplicate",
      { _tag: "action_payload_conflict", actionId: ACTION_ID, viewId: VIEW_ID },
      "already_applied",
      false,
      "Duplicate action ID with different input",
    ],
    [
      "duplicate",
      {
        _tag: "request_conflict",
        requestId: REQUEST_ID,
        detail: { _tag: "rich_view_action_conflict", actionId: ACTION_ID, viewId: VIEW_ID },
      },
      "already_applied",
      false,
      "Action already applied",
    ],
  ] as const)(
    "classifies %s cleanly with distinct guidance and recovery hints",
    (expectedClass, rawError, expectedHint, expectedReload, expectedTitle) => {
      const classified = classifyRichActionError(rawError);
      expect(classified.errorClass).toBe(expectedClass);
      expect(classified.recoveryHint).toBe(expectedHint);
      expect(classified.shouldReloadView).toBe(expectedReload);
      expect(classified.canRetryWithCurrentInput).toBe(false);
      expect(classified.preserveDraftInput).toBe(true);
      expect(classified.title).toBe(expectedTitle);
    },
  );
});

describe("RichChoiceChecklistCard envelopes, in-flight lock, error classes, and fold-in-place receipt", () => {
  it("builds choice_submit and continue_with_selection envelopes with actionId, viewId, and sourceVersion", async () => {
    const initial = resolveInitialChoiceOptionIds(CHECKLIST_COMPONENT);
    expect(initial).toEqual(["canary"]);

    // Disabled options are ignored, and maxSelections bounds are respected.
    const withLegacy = toggleChoiceOptionId(CHECKLIST_COMPONENT, initial, "legacy");
    expect(withLegacy).toEqual(["canary"]);
    const withWal = toggleChoiceOptionId(CHECKLIST_COMPONENT, initial, "wal");
    expect(withWal).toEqual(["canary", "wal"]);

    const choiceBuilt = buildChoiceActionSubmission({
      actionKind: "choice_submit",
      actionId: ACTION_ID,
      requestId: REQUEST_ID,
      viewId: VIEW_ID,
      sourceVersion: SOURCE_VERSION,
      component: CHECKLIST_COMPONENT,
      selectedOptionIds: withWal,
    });
    expect(choiceBuilt.ok).toBe(true);
    if (choiceBuilt.ok) {
      expect(choiceBuilt.submission.envelope).toEqual({
        channel: "server",
        actionId: ACTION_ID,
        viewId: VIEW_ID,
        sourceVersion: SOURCE_VERSION,
        componentId: CHECKLIST_COMPONENT.componentId,
        actionKind: "choice_submit",
        payload: { selectedOptionIds: ["canary", "wal"] },
      });
      expect(choiceBuilt.submission.commandEnvelope.command).toBe("rich_view.action");
    }

    const continueBuilt = buildChoiceActionSubmission({
      actionKind: "continue_with_selection",
      actionId: ACTION_ID,
      requestId: REQUEST_ID,
      viewId: VIEW_ID,
      sourceVersion: SOURCE_VERSION,
      component: CHECKLIST_COMPONENT,
      selectedOptionIds: withWal,
      note: "proceed immediately",
    });
    expect(continueBuilt.ok).toBe(true);
    if (continueBuilt.ok) {
      expect(continueBuilt.submission.envelope.actionKind).toBe("continue_with_selection");
      expect(continueBuilt.submission.envelope.sourceVersion).toBe(SOURCE_VERSION);

      const handler = vi.fn(async () => ({
        actionId: ACTION_ID,
        viewId: VIEW_ID,
        componentId: CHECKLIST_COMPONENT.componentId,
        actionKind: "continue_with_selection" as const,
        sourceVersion: SOURCE_VERSION,
        status: "committed" as const,
        acceptedAt: ACCEPTED_AT,
        continuation: null,
      }));
      const blocked = await executeRichServerAction({
        submission: continueBuilt.submission,
        isInFlight: true,
        submitAction: handler,
      });
      expect(blocked).toEqual({ status: "blocked_in_flight" });
      expect(handler).not.toHaveBeenCalled();

      const committed = await executeRichServerAction({
        submission: continueBuilt.submission,
        isInFlight: false,
        submitAction: handler,
      });
      expect(committed.status).toBe("committed");
      expect(handler).toHaveBeenCalledTimes(1);
    }
  });

  it("requires an exact durable receipt for a server action, even outside the connected timeline", async () => {
    const built = buildChoiceActionSubmission({
      actionKind: "choice_submit",
      actionId: ACTION_ID,
      requestId: REQUEST_ID,
      viewId: VIEW_ID,
      sourceVersion: SOURCE_VERSION,
      component: CHECKLIST_COMPONENT,
      selectedOptionIds: ["wal"],
    });
    if (!built.ok) throw new Error("Invalid test submission");
    const receipt: RichViewActionReceipt = {
      actionId: ACTION_ID,
      viewId: VIEW_ID,
      componentId: CHECKLIST_COMPONENT.componentId,
      sourceVersion: SOURCE_VERSION,
      actionKind: "choice_submit",
      status: "committed",
      acceptedAt: ACCEPTED_AT,
      continuation: null,
    };
    for (const candidate of [
      undefined,
      { status: "committed" as const },
      { ...receipt, actionId: RichActionId.make("other") },
      { ...receipt, viewId: RichViewId.make("other") },
      { ...receipt, componentId: RichComponentId.make("other") },
      { ...receipt, sourceVersion: EntityVersion.make(99) },
      { ...receipt, actionKind: "form_submit" as const },
    ]) {
      expect(
        await executeRichServerAction({
          submission: built.submission,
          isInFlight: false,
          submitAction: () => candidate,
        }),
      ).toMatchObject({
        status: "error",
        classified: { reasonCode: "unknown_outcome" },
      });
    }
    expect(
      await executeRichServerAction({ submission: built.submission, isInFlight: false }),
    ).toMatchObject({ status: "error" });
    expect(
      await executeRichServerAction({
        submission: built.submission,
        isInFlight: false,
        submitAction: () => receipt,
      }),
    ).toMatchObject({ status: "committed", receipt });
  });

  it("renders single primary CTA hierarchy, zero version badge noise, error recovery, and fold-in-place committed receipts", () => {
    const idleHtml = renderEn(
      <RichChoiceChecklistCard
        component={CHECKLIST_COMPONENT}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(idleHtml).toContain("Deployment strategy");
    expect(idleHtml).not.toContain('data-slot="rich-interactive-badge"');
    expect(idleHtml).toContain("Confirm plan");
    expect(idleHtml).toContain("Continue with this selection");
    expect(idleHtml).toContain('data-submit-state="idle"');
    expect(idleHtml).toContain('data-source-version="2"');
    expect(idleHtml).not.toContain(">v2<");
    expect(idleHtml).not.toContain('data-slot="badge"');
    expect(idleHtml).not.toContain('data-variant="outline"');
    expect(idleHtml).toMatch(
      /<button[^>]*data-slot="rich-choice-submit"[^>]*data-variant="ghost-muted"/,
    );
    expect(idleHtml).toMatch(
      /<button[^>]*data-slot="rich-choice-continue"[^>]*data-variant="default"/,
    );
    expect(idleHtml).not.toMatch(/\stitle="/);

    const noContinueHtml = renderEn(
      <RichChoiceChecklistCard
        component={{ ...CHECKLIST_COMPONENT, allowContinue: false }}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(noContinueHtml).toMatch(
      /<button[^>]*data-slot="rich-choice-submit"[^>]*data-variant="default"/,
    );
    expect(noContinueHtml).not.toContain('data-slot="rich-choice-continue"');

    const submittingHtml = renderEn(
      <RichChoiceChecklistCard
        component={CHECKLIST_COMPONENT}
        initialSubmitting
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(submittingHtml).toContain('data-submit-state="submitting"');
    expect(submittingHtml).toContain("Submitting…");
    expect(submittingHtml).toMatch(/<button[^>]*data-slot="rich-choice-submit"[^>]*disabled=""/);
    expect(submittingHtml).toMatch(/<button[^>]*data-slot="rich-choice-continue"[^>]*disabled=""/);

    const conflictHtml = renderEn(
      <RichChoiceChecklistCard
        component={CHECKLIST_COMPONENT}
        initialError={{
          _tag: "version_conflict",
          viewId: VIEW_ID,
          expectedVersion: 5,
          actualVersion: 2,
        }}
        onReloadView={vi.fn()}
        persistedSelection={["wal"]}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(conflictHtml).toContain('data-error-class="version_conflict"');
    expect(conflictHtml).toContain('data-recovery-hint="reload"');
    expect(conflictHtml).toContain("Reload");
    expect(conflictHtml).not.toContain('data-variant="outline"');
    expect(conflictHtml).toContain("latest version 5, submitted version 2");
    expect(conflictHtml).toContain('data-selected="true"');

    // Committed choice_submit folds into single-line receipt while keeping Continue accessible
    const savedReceiptHtml = renderEn(
      <RichChoiceChecklistCard
        component={CHECKLIST_COMPONENT}
        persistedReceipt={{
          actionId: ACTION_ID,
          viewId: VIEW_ID,
          componentId: CHECKLIST_COMPONENT.componentId,
          actionKind: "choice_submit",
          sourceVersion: SOURCE_VERSION,
          status: "committed",
          acceptedAt: ACCEPTED_AT,
          continuation: null,
          submittedSelection: ["canary", "wal"],
        }}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(savedReceiptHtml).toContain('data-submit-state="submitted"');
    expect(savedReceiptHtml).toContain('data-expanded="false"');
    expect(savedReceiptHtml).toContain('data-slot="rich-interactive-receipt"');
    expect(savedReceiptHtml).toContain("Canary rollout, Enable WAL");
    expect(savedReceiptHtml).toContain("Selection saved");
    expect(savedReceiptHtml).toContain('data-slot="rich-choice-continue"');
    expect(savedReceiptHtml).toContain('data-slot="rich-receipt-toggle"');
    expect(savedReceiptHtml).toContain('aria-expanded="false"');
    expect(savedReceiptHtml).not.toContain('data-slot="rich-choice-options"');

    const replayReceipt: RichViewActionReceipt = {
      actionId: ACTION_ID,
      viewId: VIEW_ID,
      componentId: CHECKLIST_COMPONENT.componentId,
      actionKind: "continue_with_selection",
      sourceVersion: SOURCE_VERSION,
      status: "committed",
      acceptedAt: ACCEPTED_AT,
      continuation: {
        kind: "user_turn_input",
        viewId: VIEW_ID,
        componentId: CHECKLIST_COMPONENT.componentId,
        selectedOptionIds: ["wal"],
        selectedLabels: ["Enable WAL"],
        summaryText: "Enable WAL",
      },
    };
    const replayHtml = renderEn(
      <RichChoiceChecklistCard
        component={CHECKLIST_COMPONENT}
        persistedReceipt={replayReceipt}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(replayHtml).toContain('data-submit-state="submitted"');
    expect(replayHtml).toContain('data-slot="rich-interactive-receipt"');
    expect(replayHtml).toContain("Enable WAL");
    expect(replayHtml).toContain("Continued with selection");
    expect(replayHtml).toContain('aria-expanded="false"');
    expect(replayHtml).not.toContain('data-slot="rich-choice-continue"');
    expect(replayHtml).not.toContain('data-slot="rich-choice-options"');
  });
});

describe("RichFormCard validation, tactile range track, submission envelopes, and fold-in-place receipt", () => {
  it("validates required, unsafe text, numeric bounds, and emits exact form_submit envelopes", async () => {
    const defaults = resolveInitialFormValues(FORM_COMPONENT);
    expect(defaults).toEqual({
      branchName: "",
      notes: "",
      workers: 2,
      strict: true,
      profile: "safe",
      threshold: 80,
    });

    const missingRequired = validateRichFormClientFields(FORM_COMPONENT, defaults);
    expect(missingRequired.valid).toBe(false);
    expect(missingRequired.fieldErrors.branchName).toBe("This field is required.");

    const badTextAndNumber = validateRichFormClientFields(
      FORM_COMPONENT,
      {
        ...defaults,
        branchName: "<script>alert(1)</script>",
        workers: 99,
      },
      { workers: "99" },
    );
    expect(badTextAndNumber.valid).toBe(false);
    expect(badTextAndNumber.fieldErrors.branchName).toBe(
      "HTML tags or script syntax are not allowed.",
    );
    expect(badTextAndNumber.fieldErrors.workers).toBe("Must be 8 or less.");

    const built = buildFormActionSubmission({
      actionId: ACTION_ID,
      requestId: REQUEST_ID,
      viewId: VIEW_ID,
      sourceVersion: SOURCE_VERSION,
      component: FORM_COMPONENT,
      values: {
        branchName: "feat/rich-ui",
        notes: "Validated rollout parameters",
        workers: 4,
        strict: true,
        profile: "fast",
        threshold: 85,
      },
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.submission.envelope).toEqual({
        channel: "server",
        actionId: ACTION_ID,
        viewId: VIEW_ID,
        sourceVersion: SOURCE_VERSION,
        componentId: FORM_COMPONENT.componentId,
        actionKind: "form_submit",
        payload: {
          values: {
            branchName: "feat/rich-ui",
            notes: "Validated rollout parameters",
            workers: 4,
            strict: true,
            profile: "fast",
            threshold: 85,
          },
        },
      });

      const errResult = await executeRichServerAction({
        submission: built.submission,
        isInFlight: false,
        submitAction: async () => ({
          status: "error",
          error: { _tag: "permission_denied", viewId: VIEW_ID, reason: "project_grant_revoked" },
        }),
      });
      expect(errResult.status).toBe("error");
      if (errResult.status === "error") {
        expect(errResult.classified.errorClass).toBe("unauthorized");
        expect(errResult.classified.recoveryHint).toBe("permission_denied");
      }
    }
  });

  it("renders optional field hints without asterisks, custom tactile range capsule, 4 error banners, and fold-in-place receipt", () => {
    const formErrorPairs = [
      [
        "invalidated_or_expired",
        { _tag: "view_invalidated", viewId: VIEW_ID, reason: "view_deleted" },
      ],
      ["unauthorized", { _tag: "permission_denied", viewId: VIEW_ID, reason: "bot_not_active" }],
      [
        "version_conflict",
        { _tag: "version_conflict", viewId: VIEW_ID, expectedVersion: 3, actualVersion: 2 },
      ],
      ["duplicate", { _tag: "duplicate_action", actionId: ACTION_ID, viewId: VIEW_ID }],
    ] as const;

    for (const [errorClass, err] of formErrorPairs) {
      const html = renderEn(
        <RichFormCard
          component={FORM_COMPONENT}
          initialError={err}
          persistedValues={{ branchName: "keep-my-branch", workers: 4 }}
          sourceVersion={SOURCE_VERSION}
          viewId={VIEW_ID}
        />,
      );
      expect(html).toContain(`data-error-class="${errorClass}"`);
      expect(html).not.toContain('data-slot="rich-interactive-badge"');
      expect(html).not.toContain('data-slot="rich-form-field-icon"');
      expect(html).toContain('data-layout="inline"');
      expect(html).toContain('data-layout="stacked"');
      expect(html).toContain('data-source-version="2"');
      expect(html).not.toContain(">v2<");
      expect(html).not.toContain('data-slot="rich-form-required-mark"');
      expect(html).toContain('data-slot="rich-form-optional-mark"');
      expect(html).toContain("(optional)");
      expect(html).toContain('aria-required="true"');
      expect(html).toContain('value="keep-my-branch"');
      expect(html).toContain('value="4"');
      expect(html).toContain('data-submit-state="error"');
      expect(html).toContain("<textarea");
      expect(html).toContain('data-slot="rich-form-range-track"');
      expect(html).toContain('data-slot="rich-form-range-fill"');
      expect(html).toContain('data-slot="rich-form-range-thumb"');
      expect(html).toContain('type="range"');
      expect(html).toContain('role="switch"');
    }

    const submittedHtml = renderEn(
      <RichFormCard
        component={FORM_COMPONENT}
        persistedReceipt={{
          actionId: ACTION_ID,
          viewId: VIEW_ID,
          componentId: FORM_COMPONENT.componentId,
          actionKind: "form_submit",
          sourceVersion: SOURCE_VERSION,
          status: "committed",
          acceptedAt: ACCEPTED_AT,
          continuation: null,
        }}
        persistedValues={{ branchName: "feat/done" }}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(submittedHtml).toContain('data-submit-state="submitted"');
    expect(submittedHtml).toContain('data-expanded="false"');
    expect(submittedHtml).toContain('data-slot="rich-interactive-receipt"');
    expect(submittedHtml).toContain("Worker tuning");
    expect(submittedHtml).toContain("Target branch: feat/done");
    expect(submittedHtml).not.toContain("Worker count: 2");
    expect(submittedHtml).toContain("Submitted");
    expect(submittedHtml).toContain('data-slot="rich-receipt-toggle"');
    expect(submittedHtml).toContain('aria-expanded="false"');
    expect(submittedHtml).not.toContain('data-slot="rich-form-submit"');

    const reopened = renderEn(
      <RichFormCard
        component={FORM_COMPONENT}
        defaultDetailsOpen
        persistedReceipt={{
          actionId: ACTION_ID,
          viewId: VIEW_ID,
          componentId: FORM_COMPONENT.componentId,
          actionKind: "form_submit",
          sourceVersion: SOURCE_VERSION,
          status: "committed",
          acceptedAt: ACCEPTED_AT,
          continuation: null,
          submittedValues: {
            branchName: "feat/rich-ui",
            notes: "custom rollout",
            workers: 4,
            strict: false,
            profile: "fast",
            threshold: 85,
            apiKey: "do-not-show",
          },
        }}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(reopened).toContain('data-expanded="true"');
    expect(reopened).toContain('data-slot="rich-receipt-details"');
    expect(reopened).toContain('value="feat/rich-ui"');
    expect(reopened).toContain("custom rollout");
    expect(reopened).toContain('value="4"');
    expect(reopened).toContain("Fast");
    expect(reopened).toContain(">85<");
    expect(reopened).not.toContain('value="2"');
    expect(reopened).not.toContain(">80<");
    expect(reopened).not.toContain("do-not-show");
    expect(reopened).not.toContain("Worker count: 2");

    const unavailable = renderEn(
      <RichFormCard
        component={FORM_COMPONENT}
        defaultDetailsOpen
        persistedReceipt={{
          actionId: ACTION_ID,
          viewId: VIEW_ID,
          componentId: FORM_COMPONENT.componentId,
          actionKind: "form_submit",
          sourceVersion: SOURCE_VERSION,
          status: "committed",
          acceptedAt: ACCEPTED_AT,
          continuation: null,
        }}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(unavailable).toContain('data-slot="rich-receipt-confirmation"');
    expect(unavailable).toContain(ACCEPTED_AT);
    expect(unavailable).not.toContain('value="2"');
    expect(unavailable).not.toContain(">80<");
    expect(unavailable).not.toContain('data-slot="rich-form-field"');
    expect(
      displayableSubmittedFormValues([{ name: "branchName" }, { name: "apiKey" }], {
        branchName: "feat/rich-ui",
        apiKey: "do-not-show",
      }),
    ).toEqual({ branchName: "feat/rich-ui" });

    expect(Object.keys(INTERACTIVE_COMPONENT_RENDERERS).sort()).toEqual([
      "choice_checklist",
      "form",
      "option_compare",
    ]);

    const optionCompare: RichOptionCompareComponent = {
      kind: "option_compare",
      componentId: RichComponentId.make("compare-1"),
      title: "Storage journal strategy",
      prompt: "Pick the concurrency tradeoff for local persistence.",
      allowContinue: true,
      options: [
        {
          optionId: "wal",
          label: "SQLite WAL",
          badge: "Recommended",
          summary: "Concurrent readers with bounded checkpoint frames.",
          points: ["Zero external daemon", "Single-writer transaction safety"],
          selected: true,
        },
        {
          optionId: "rollback",
          label: "Rollback journal",
          summary: "Conservative file lock per write.",
          points: ["Simpler recovery files", "Blocks readers during commit"],
        },
        {
          optionId: "memory",
          label: "Ephemeral memory",
          summary: "No durability across restarts.",
          disabled: true,
        },
      ],
    };

    expect(resolveInitialChoiceOptionIds(optionCompare)).toEqual(["wal"]);
    expect(toggleChoiceOptionId(optionCompare, ["wal"], "memory")).toEqual(["wal"]);
    expect(toggleChoiceOptionId(optionCompare, ["wal"], "rollback")).toEqual(["rollback"]);

    const emptyCompareBuilt = buildChoiceActionSubmission({
      actionKind: "continue_with_selection",
      actionId: ACTION_ID,
      requestId: REQUEST_ID,
      viewId: VIEW_ID,
      sourceVersion: SOURCE_VERSION,
      component: optionCompare,
      selectedOptionIds: [],
    });
    expect(emptyCompareBuilt.ok).toBe(false);

    const compareBuilt = buildChoiceActionSubmission({
      actionKind: "continue_with_selection",
      actionId: ACTION_ID,
      requestId: REQUEST_ID,
      viewId: VIEW_ID,
      sourceVersion: SOURCE_VERSION,
      component: optionCompare,
      selectedOptionIds: ["wal"],
    });
    expect(compareBuilt.ok).toBe(true);
    if (compareBuilt.ok) {
      expect(compareBuilt.submission.envelope).toEqual({
        channel: "server",
        actionId: ACTION_ID,
        viewId: VIEW_ID,
        sourceVersion: SOURCE_VERSION,
        componentId: optionCompare.componentId,
        actionKind: "continue_with_selection",
        payload: { selectedOptionIds: ["wal"] },
      });
    }

    const compareIdleHtml = renderEn(
      <RichOptionCompareCard
        component={optionCompare}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(compareIdleHtml).toContain('data-slot="rich-option-compare-card"');
    expect(compareIdleHtml).toContain('data-component-kind="option_compare"');
    expect(compareIdleHtml).toContain("Recommended");
    expect(compareIdleHtml).toContain("Zero external daemon");
    expect(compareIdleHtml).toContain("Select and continue");
    expect(compareIdleHtml).not.toContain('data-slot="rich-interactive-badge"');

    const compareReceiptHtml = renderEn(
      <RichOptionCompareCard
        component={optionCompare}
        persistedReceipt={{
          actionId: ACTION_ID,
          viewId: VIEW_ID,
          componentId: optionCompare.componentId,
          actionKind: "continue_with_selection",
          sourceVersion: SOURCE_VERSION,
          status: "committed",
          acceptedAt: ACCEPTED_AT,
          continuation: {
            kind: "user_turn_input",
            viewId: VIEW_ID,
            componentId: optionCompare.componentId,
            selectedOptionIds: ["wal"],
            selectedLabels: ["SQLite WAL"],
            summaryText: "SQLite WAL",
          },
        }}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(compareReceiptHtml).toContain('data-slot="rich-interactive-receipt"');
    expect(compareReceiptHtml).toContain("SQLite WAL");
    expect(compareReceiptHtml).toContain("Continued with selection");

    const savedCompareHtml = renderEn(
      <RichOptionCompareCard
        component={{ ...optionCompare, allowContinue: false }}
        persistedReceipt={{
          actionId: ACTION_ID,
          viewId: VIEW_ID,
          componentId: optionCompare.componentId,
          actionKind: "choice_submit",
          sourceVersion: SOURCE_VERSION,
          status: "committed",
          acceptedAt: ACCEPTED_AT,
          continuation: null,
          submittedSelection: ["wal"],
        }}
        sourceVersion={SOURCE_VERSION}
        viewId={VIEW_ID}
      />,
    );
    expect(savedCompareHtml).toContain("SQLite WAL");
    expect(savedCompareHtml).toContain("Selection saved");

    const registryHtml = renderEn(
      <>
        {INTERACTIVE_COMPONENT_RENDERERS.choice_checklist({
          viewId: VIEW_ID,
          sourceVersion: SOURCE_VERSION,
          component: CHECKLIST_COMPONENT,
        })}
        {INTERACTIVE_COMPONENT_RENDERERS.option_compare({
          viewId: VIEW_ID,
          sourceVersion: SOURCE_VERSION,
          component: optionCompare,
        })}
        {INTERACTIVE_COMPONENT_RENDERERS.form({
          viewId: VIEW_ID,
          sourceVersion: SOURCE_VERSION,
          component: FORM_COMPONENT,
        })}
      </>,
    );
    expect(registryHtml).toContain("Deployment strategy");
    expect(registryHtml).toContain("Storage journal strategy");
    expect(registryHtml).toContain("Worker tuning");

    const css = NodeFS.readFileSync(
      new URL(
        "../../../../../src/domains/conversation/rich-content/actions/rich-actions.css",
        import.meta.url,
      ),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/i);
    expect(css).not.toContain("1px solid var(--ex-border)");
    expect(css).toContain("--ex-card-ring-shadow");
    expect(css).toContain("--ex-well-bg");
  });
});
