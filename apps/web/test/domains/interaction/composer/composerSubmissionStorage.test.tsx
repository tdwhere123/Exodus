import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposer";
import {
  buildComposerSendEnvelope,
  createDefaultQueueState,
} from "~/domains/interaction/composer/composerSendState";
import type { ComposerSendState } from "~/domains/interaction/composer/composerTypes";
import {
  executeComposerSend,
  getComposerSendScope,
} from "~/domains/interaction/send/composerSubmission";
import { COMPOSER_SUBMISSION_KEY_PREFIX } from "~/domains/interaction/send/composerSubmissionPersistence";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

import { CONV_MAIN, MAIN_TARGET, REQ_1, makeMemoryStorage } from "./composer.test-fixtures";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
const session = {
  environmentId: EnvironmentId.make("draft-test"),
  localSubjectId: "owner",
  canSend: true,
};

it.each(["throws", "returns null", "returns undefined"])(
  "fails closed when the browser storage getter %s",
  async (behavior) => {
    vi.stubGlobal("window", {
      get localStorage() {
        if (behavior === "throws") throw new DOMException("Storage denied", "SecurityError");
        return behavior === "returns null" ? null : undefined;
      },
    });
    try {
      const store = createInteractionTargetStore({ session });
      store.setDraftText(CONV_MAIN, "Keep this draft");
      const submittedDraft = store.getDraft(CONV_MAIN);
      const sendScope = getComposerSendScope(session.environmentId, CONV_MAIN);
      const queueState = createDefaultQueueState(MAIN_TARGET);
      const built = buildComposerSendEnvelope({
        target: MAIN_TARGET,
        requestId: REQ_1,
        text: "Keep this draft",
        queueState,
      });
      if (built.kind !== "ready") throw new Error("Expected a ready submission");
      const submission = {
        envelope: built.envelope,
        conversationId: CONV_MAIN,
        submittedDraft,
        activeRunPresent: false,
        pausedQueue: queueState.pausedQueue,
        heldQueueDisposition: built.heldQueueDisposition,
        steered: false,
      };
      expect(store.setFrozenSubmission(sendScope, submission)).toEqual({
        ok: false,
        reason: "storage_write_failed",
      });
      expect(store.getComposerSendState(sendScope)).toBeUndefined();
      const dispatchEnvelope = vi.fn();
      expect(
        await executeComposerSend({
          environmentId: session.environmentId,
          target: MAIN_TARGET,
          store,
          requestId: REQ_1,
          queueState,
          dispatchEnvelope,
        }),
      ).toMatchObject({ status: "error", reason: "storage_write_failed" });
      expect(dispatchEnvelope).not.toHaveBeenCalled();
      expect(store.getDraft(CONV_MAIN)).toBe(submittedDraft);

      const memory = createInteractionTargetStore({ storage: null });
      expect(memory.setFrozenSubmission(sendScope, submission)).toEqual({ ok: true });
      expect(memory.markFrozenSubmissionUnknown(sendScope)).toEqual({ ok: true });
      expect(memory.getComposerSendState(sendScope)).toEqual({
        phase: "unknown",
        requestId: REQ_1,
        submission,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("requires a frozen submission before marking an outcome unknown", () => {
  const store = createInteractionTargetStore({ storage: null });
  const sendScope = getComposerSendScope(null, CONV_MAIN);
  expect(store.markFrozenSubmissionUnknown(sendScope)).toEqual({
    ok: false,
    reason: "missing_frozen_submission",
  });
  expect(store.getComposerSendState(sendScope)).toBeUndefined();
});

it("keeps the original frozen request when persisting an unknown outcome fails", async () => {
  const storage = makeMemoryStorage();
  const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
  store.setDraftText(CONV_MAIN, "Original draft");
  const sendScope = getComposerSendScope(null, CONV_MAIN);
  const recoveryKey = COMPOSER_SUBMISSION_KEY_PREFIX + sendScope;
  const queueState = createDefaultQueueState(MAIN_TARGET);
  const writes = vi.spyOn(storage, "setItem");
  const dispatchEnvelope = vi.fn(async () => {
    writes.mockImplementationOnce(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    return { kind: "unknown" as const, accepted: false as const };
  });
  const phases = vi.fn<(state: ComposerSendState) => void>();
  expect(
    await executeComposerSend({
      target: MAIN_TARGET,
      store,
      requestId: REQ_1,
      queueState,
      dispatchEnvelope,
      onPhaseChange: phases,
    }),
  ).toMatchObject({ status: "dispatched", classification: { kind: "unknown" } });
  const sent = phases.mock.calls[0]?.[0];
  if (sent?.phase !== "sending" || sent.submission === undefined) {
    throw new Error("Expected the original frozen submission");
  }
  const unknown = store.getComposerSendState(sendScope);
  expect(unknown).toMatchObject({
    phase: "unknown",
    requestId: REQ_1,
    retryBlockedReason: "storage_write_failed",
  });
  expect(unknown?.phase === "unknown" && unknown.submission).toBe(sent.submission);
  expect(phases).toHaveBeenLastCalledWith(unknown);
  expect(storage.getItem(recoveryKey)).toBe(JSON.stringify(sent.submission));
  const reloaded = createInteractionTargetStore({ storage });
  expect(reloaded.getComposerSendState(sendScope)).toMatchObject({
    phase: "unknown",
    requestId: REQ_1,
    submission: sent.submission,
  });
  expect(
    await executeComposerSend({
      target: MAIN_TARGET,
      store,
      requestId: REQ_1,
      queueState,
      dispatchEnvelope,
    }),
  ).toEqual({ status: "blocked" });
  expect(dispatchEnvelope).toHaveBeenCalledOnce();
});

it.each(["draft", "recovery"])(
  "keeps the draft when its %s write fails before dispatch",
  async (write) => {
    const storage = makeMemoryStorage();
    const store = createInteractionTargetStore({ storage });
    const setItem = storage.setItem;
    const sendScope = getComposerSendScope(null, CONV_MAIN);
    const recoveryKey = COMPOSER_SUBMISSION_KEY_PREFIX + sendScope;
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      const record = key === recoveryKey ? "recovery" : "draft";
      if (record === write) throw new DOMException("Storage full", "QuotaExceededError");
      setItem(key, value);
    });
    store.setDraftText(CONV_MAIN, "Keep this draft");
    const draft = store.getDraft(CONV_MAIN);
    const dispatchEnvelope = vi.fn();
    const onPhaseChange = vi.fn();

    expect(
      await executeComposerSend({
        target: MAIN_TARGET,
        store,
        requestId: REQ_1,
        queueState: createDefaultQueueState(MAIN_TARGET),
        dispatchEnvelope,
        onPhaseChange,
      }),
    ).toMatchObject({ status: "error", reason: "storage_write_failed" });
    const failure = { phase: "error", requestId: REQ_1, reason: "storage_write_failed" };
    expect(dispatchEnvelope).not.toHaveBeenCalled();
    expect(onPhaseChange).toHaveBeenCalledExactlyOnceWith(failure);
    expect(store.getComposerSendState(sendScope)).toEqual(failure);
    expect(storage.getItem(recoveryKey)).toBeNull();
    expect(store.getDraft(CONV_MAIN)).toBe(draft);
    expect(createInteractionTargetStore({ storage }).getDraft(CONV_MAIN)).toEqual(
      write === "recovery" ? draft : undefined,
    );

    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ExodusComposer target={MAIN_TARGET} store={store} />
      </GTProvider>,
    );
    expect(html).toContain(
      "Could not save recovery state in browser storage. Your message was not sent.",
    );
    expect(html).toContain("Keep this draft");
  },
);
