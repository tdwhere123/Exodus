import { AuthTerminalOperateScope, EnvironmentAuthorizationError } from "@exodus/contracts/access";
import { TerminalSessionLookupError } from "@exodus/contracts/workspace";
import { EnvironmentRpcUnavailableError } from "@exodus/client-runtime/transport/rpc";
import { EMPTY_TERMINAL_BUFFER_STATE } from "@exodus/client-runtime/workspace";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import {
  classifyTerminalCloseFailure,
  classifyTerminalObserveResult,
} from "~/domains/environment/terminal/terminalTermination";

describe("classifyTerminalCloseFailure", () => {
  it("classifies timeout, interrupt, and transport disconnect as unknown", () => {
    const genericFailure = AsyncResult.fail(new Error("boom"));
    expect(classifyTerminalCloseFailure(genericFailure, true)).toBe("unknown");

    const interrupted = AsyncResult.failure(Cause.interrupt(1));
    expect(classifyTerminalCloseFailure(interrupted, false)).toBe("unknown");

    const unavailable = AsyncResult.fail(
      new EnvironmentRpcUnavailableError({
        environmentId: "env-1",
        message: "Host disconnected",
      }),
    );
    expect(classifyTerminalCloseFailure(unavailable, false)).toBe("unknown");
  });

  it("classifies definitive host rejections as failed", () => {
    const authFailure = AsyncResult.fail(
      new EnvironmentAuthorizationError({
        requiredScope: AuthTerminalOperateScope,
        requiredPermission: AuthTerminalOperateScope,
        message: "Permission denied",
      }),
    );
    expect(classifyTerminalCloseFailure(authFailure, false)).toBe("failed");

    const genericFailure = AsyncResult.fail(new Error("Host rejected close"));
    expect(classifyTerminalCloseFailure(genericFailure, false)).toBe("failed");
  });
});

describe("classifyTerminalObserveResult", () => {
  it("recognizes running, exited, missing-session, and transport-unknown outcomes", () => {
    expect(
      classifyTerminalObserveResult(
        AsyncResult.success({ ...EMPTY_TERMINAL_BUFFER_STATE, status: "closed", version: 0 }),
      ),
    ).toBe("unknown");

    expect(
      classifyTerminalObserveResult(
        AsyncResult.success({ ...EMPTY_TERMINAL_BUFFER_STATE, status: "running", version: 1 }),
      ),
    ).toBe("running");

    expect(
      classifyTerminalObserveResult(
        AsyncResult.success({ ...EMPTY_TERMINAL_BUFFER_STATE, status: "closed", version: 1 }),
      ),
    ).toBe("exited");

    expect(
      classifyTerminalObserveResult(
        AsyncResult.success({ ...EMPTY_TERMINAL_BUFFER_STATE, status: "exited", version: 1 }),
      ),
    ).toBe("exited");

    expect(
      classifyTerminalObserveResult(
        AsyncResult.fail(new TerminalSessionLookupError({ threadId: "t-1", terminalId: "term-1" })),
      ),
    ).toBe("exited");

    expect(
      classifyTerminalObserveResult(
        AsyncResult.fail(
          new EnvironmentRpcUnavailableError({
            environmentId: "env-1",
            message: "Still offline",
          }),
        ),
      ),
    ).toBe("unknown");
  });
});
