import { ThreadId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import {
  PreviewHostOperationError,
  executePreviewHostOperation,
  formatPreviewHostFailure,
  probeStillImagePaint,
  terminateUnresponsiveScript,
  terminateUnresponsiveScriptEffect,
  toOperationError,
  toPreviewAutomationResponseOutcome,
} from "../src/host/index.ts";
import { DottedPatternTooLongError } from "../src/page/index.ts";
import { BrowserControlInterrupted } from "../src/state/index.ts";

describe("PreviewHost errors & classification", () => {
  it("classifies control interruption, timeouts with stripped ANSI call log, selectors, editability, and generic errors", () => {
    const interrupted = toOperationError(
      new BrowserControlInterrupted({ message: "Human took control.", reason: "humanControl" }),
    );
    expect(interrupted).toBeInstanceOf(PreviewHostOperationError);
    expect(interrupted.tag).toBe("PreviewAutomationControlInterruptedError");
    expect(interrupted.detail).toBe("humanControl");

    const timeout = new Error(
      "locator.click: Timeout 5000ms exceeded.\nCall log:\n\u001b[2m  - element is not visible\u001b[22m\n\u001b[2m  - retrying click action\u001b[22m",
    );
    timeout.name = "TimeoutError";
    const timedOutOp = toOperationError(timeout, 5000);
    expect(timedOutOp.tag).toBe("PreviewAutomationTimeoutError");
    expect(timedOutOp.message).toBe(
      "locator.click: Timeout 5000ms exceeded. Playwright last saw: element is not visible.",
    );
    expect(timedOutOp.detail).toEqual({ timeoutMs: 5000 });

    expect(
      toOperationError(new Error("Unexpected token '=' while parsing selector `button[`")).tag,
    ).toBe("PreviewAutomationInvalidSelectorError");
    expect(toOperationError(new Error("Element is not an <input> element")).tag).toBe(
      "PreviewAutomationTargetNotEditableError",
    );
    expect(toOperationError(new DottedPatternTooLongError()).tag).toBe(
      "PreviewAutomationExecutionError",
    );
    expect(toOperationError("boom")).toMatchObject({
      tag: "PreviewAutomationExecutionError",
      message: "boom",
    });
  });

  it("formats failure outcomes cleanly", () => {
    const err = new PreviewHostOperationError({
      tag: "PreviewAutomationTimeoutError",
      message: "Timed out",
      detail: { timeoutMs: 1000 },
    });
    expect(formatPreviewHostFailure(err)).toEqual({
      ok: false,
      error: {
        _tag: "PreviewAutomationTimeoutError",
        message: "Timed out",
        detail: { timeoutMs: 1000 },
      },
    });
  });
});

describe("PreviewHostPort & runtime helpers", () => {
  it("terminates unresponsive scripts when Runtime.evaluate exceeds probe deadline", async () => {
    const calls: Array<string> = [];
    const responsive = await terminateUnresponsiveScript(
      async (method) => {
        calls.push(method);
        return {};
      },
      { probeMs: 50 },
    );
    expect(responsive).toBe(true);
    expect(calls).toEqual(["Runtime.evaluate"]);

    const hungCalls: Array<string> = [];
    const hung = await terminateUnresponsiveScript(
      (method) => {
        hungCalls.push(method);
        if (method === "Runtime.evaluate") return new Promise(() => {});
        return Promise.resolve({});
      },
      { probeMs: 5 },
    );
    expect(hung).toBe(false);
    expect(hungCalls).toEqual(["Runtime.evaluate", "Runtime.terminateExecution"]);
  });

  it.effect("terminates unresponsive scripts under Effect virtual clock", () =>
    Effect.gen(function* () {
      const probed = yield* Deferred.make<void>();
      let terminated = false;
      const fiber = yield* terminateUnresponsiveScriptEffect((method) => {
        if (method === "Runtime.evaluate") {
          Deferred.doneUnsafe(probed, Effect.void);
          return new Promise(() => {});
        }
        if (method === "Runtime.terminateExecution") terminated = true;
        return Promise.resolve({});
      }, 1_000).pipe(Effect.forkChild);

      yield* Deferred.await(probed);
      yield* TestClock.adjust(1_000);
      expect(yield* Fiber.join(fiber)).toBe(false);
      expect(terminated).toBe(true);
    }),
  );

  it.effect(
    "probes still image paint boundary across frameTree, isolated world, and evaluate",
    () =>
      Effect.gen(function* () {
        const methods: Array<string> = [];
        const makePaintError = (message: string) =>
          new PreviewHostOperationError({ tag: "PreviewAutomationExecutionError", message });
        yield* probeStillImagePaint(
          (method) =>
            Effect.sync((): unknown => {
              methods.push(method);
              if (method === "Page.getFrameTree")
                return { frameTree: { frame: { id: "frame-1" } } };
              if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
              return { result: { value: true } };
            }),
          makePaintError,
          250,
        );
        expect(methods).toEqual([
          "Page.getFrameTree",
          "Page.createIsolatedWorld",
          "Runtime.evaluate",
        ]);

        const failure = yield* Effect.flip(
          probeStillImagePaint(() => Effect.succeed<unknown>({}), makePaintError),
        );
        expect(failure.message).toBe("The preview paint frame is unavailable.");
      }),
  );

  it.effect("maps host automation outcomes and finalizes cleanly", () =>
    Effect.gen(function* () {
      let finalized = false;
      const now = yield* Clock.currentTimeMillis;
      const request = {
        requestId: "req-1",
        threadId: ThreadId.make("thread-1"),
        tabId: "tab-1",
        operation: "status",
        timeoutMs: 1000,
        input: {},
      } as const;
      const ok = yield* executePreviewHostOperation(
        { runOperation: async () => ({ ready: true }) },
        request,
        now + 1000,
        () => {
          finalized = true;
        },
      );
      expect(finalized).toBe(true);
      expect(ok).toEqual({ ok: true, result: { ready: true } });

      const failed = yield* toPreviewAutomationResponseOutcome(
        Effect.fail(
          new PreviewHostOperationError({
            tag: "PreviewAutomationExecutionError",
            message: "failed",
          }),
        ),
      );
      expect(failed).toEqual({
        ok: false,
        error: { _tag: "PreviewAutomationExecutionError", message: "failed" },
      });
    }),
  );
});
