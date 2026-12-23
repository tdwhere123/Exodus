import "../conversation.test.css";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import { EnvironmentId, RunId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const sentCommands: unknown[] = [];

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: () => async (payload: unknown) => {
    sentCommands.push(payload);
    return { _tag: "Success" as const, value: { sequence: 1 } };
  },
}));

import { TimelineRunNotice } from "~/domains/conversation/timeline/live/TimelineRunNotice";
import { useTimelineRuntimeRequestResponder } from "~/domains/conversation/timeline/requests/useTimelineRuntimeRequestResponder";
import { render } from "../../../render";
import { timelineItem, turnItemBase } from "./timeline.test-fixtures";

function failedErrorRow(
  failureClass:
    | "provider_error"
    | "transport_error"
    | "usage_limit"
    | "permission_error"
    | "validation_error"
    | "unknown",
  retryable: boolean | null = null,
  runId: RunId | null = RunId.make("run-e36"),
): TimelineWindowItem {
  return {
    ...timelineItem("err-e36", 1),
    runId,
    messageId: null,
    item: {
      ...turnItemBase("err-e36", 1),
      type: "error",
      failure: {
        class: failureClass,
        code: "500",
        message: "HTTP 500 upstream model service error",
        retryable,
      },
    },
    textPreview: "HTTP 500 upstream model service error",
  };
}

describe("TimelineRunNotice failed turn retry (LD-08 / E36)", () => {
  it("shows a Retry button on latest failed model turn and prevents duplicate dispatches while in flight", async () => {
    let resolveRetry!: (value: boolean) => void;
    const onRetryRun = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRetry = resolve;
        }),
    );
    const row = failedErrorRow("provider_error");

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <TimelineRunNotice row={row} onRetryRun={onRetryRun} canRetry />
      </GTProvider>,
    );

    const retryBtn = screen.getByRole("button", { name: "Retry" });
    await expect.element(retryBtn).toBeVisible();

    await userEvent.click(retryBtn);
    expect(onRetryRun).toHaveBeenCalledTimes(1);
    expect(onRetryRun).toHaveBeenCalledWith(row);
    await expect.element(retryBtn).toBeDisabled();

    resolveRetry(true);
    await expect.element(retryBtn).toBeEnabled();
  });

  it("hides Retry for non-latest turns, non-retryable failures, and permission/validation errors", async () => {
    const onRetryRun = vi.fn();

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div>
          <TimelineRunNotice
            row={failedErrorRow("provider_error")}
            onRetryRun={onRetryRun}
            canRetry={false}
          />
          <TimelineRunNotice
            row={failedErrorRow("provider_error", false)}
            onRetryRun={onRetryRun}
            canRetry
          />
          <TimelineRunNotice
            row={failedErrorRow("permission_error")}
            onRetryRun={onRetryRun}
            canRetry
          />
          <TimelineRunNotice
            row={failedErrorRow("validation_error")}
            onRetryRun={onRetryRun}
            canRetry
          />
          <TimelineRunNotice
            row={failedErrorRow("provider_error", null, null)}
            onRetryRun={onRetryRun}
            canRetry
          />
        </div>
      </GTProvider>,
    );

    expect(screen.container.querySelectorAll("button")).toHaveLength(0);
  });

  it("dispatches manualContinuationOfRunId with empty text so user message is never duplicated", async () => {
    sentCommands.length = 0;
    const envId = EnvironmentId.make("env-e36");
    const row = failedErrorRow("provider_error");

    function Harness() {
      const { retryFailedRun } = useTimelineRuntimeRequestResponder(envId);
      return <TimelineRunNotice row={row} onRetryRun={retryFailedRun} canRetry />;
    }

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <Harness />
      </GTProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await vi.waitFor(() => expect(sentCommands).toHaveLength(1));

    expect(sentCommands[0]).toMatchObject({
      environmentId: envId,
      input: {
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        threadId: row.threadId,
        text: "",
        attachments: [],
        manualContinuationOfRunId: row.runId,
        dispatchMode: { type: "start_immediately" },
      },
    });
  });
});
