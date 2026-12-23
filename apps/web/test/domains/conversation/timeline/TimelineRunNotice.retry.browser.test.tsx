import "../conversation.test.css";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import { EnvironmentId, RunId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const sentCommands: unknown[] = [];
type MockCommandOutcome =
  | { readonly _tag: "Success"; readonly value: { readonly sequence: number } }
  | { readonly _tag: "Failure"; readonly cause: unknown };
let nextCommandOutcome: MockCommandOutcome = {
  _tag: "Success",
  value: { sequence: 1 },
};
let pendingCommand: Promise<MockCommandOutcome> | null = null;

vi.mock("~/rpc/atomHooks", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/rpc/atomHooks")>();
  return {
    ...original,
    useAtomCommand: () => async (payload: unknown) => {
      sentCommands.push(payload);
      if (pendingCommand !== null) return pendingCommand;
      return nextCommandOutcome;
    },
  };
});

import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import { useTimelineRuntimeRequestResponder } from "~/domains/conversation/timeline/requests/useTimelineRuntimeRequestResponder";
import {
  latestRetryableErrorKey,
  readAnchorKey,
  timelineItemKey,
  timelineReadAnchor,
} from "~/domains/conversation/timeline/timelineState";
import { render } from "../../../render";
import { timelineItem, turnItemBase } from "./timeline.test-fixtures";

function failedErrorRow(
  id: string,
  displayOrder: number,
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
    ...timelineItem(id, displayOrder),
    runId,
    messageId: null,
    item: {
      ...turnItemBase(id, displayOrder),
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

function renderTimelineRows({
  items,
  hasNewer,
  environmentId,
  onRetryRun,
}: {
  readonly items: readonly TimelineWindowItem[];
  readonly hasNewer: boolean;
  readonly environmentId: EnvironmentId;
  readonly onRetryRun: (item: TimelineWindowItem) => Promise<boolean> | boolean | void;
}) {
  // Mirror ConversationTimelineContent + TimelineViewport production derivation:
  const latestItem = items.findLast((item) => timelineReadAnchor(item) !== null);
  const latestAnchor = latestItem ? timelineReadAnchor(latestItem) : null;
  const latestKey = latestAnchor ? readAnchorKey(latestAnchor) : null;
  const retryableErrorKey = latestRetryableErrorKey(items, hasNewer);

  return (
    <div>
      {items.map((item) => {
        const key = timelineItemKey(item);
        return (
          <TimelineRow
            key={key}
            row={{ kind: "item", key, item }}
            visible
            latestKey={key === latestKey ? latestKey : undefined}
            canRetryError={retryableErrorKey !== null && key === retryableErrorKey}
            environmentId={environmentId}
            onOpenAnchor={() => {}}
            onRetryRun={onRetryRun}
          />
        );
      })}
    </div>
  );
}

describe("TimelineRow + latestRetryableErrorKey failed turn retry (LD-08 / E36)", () => {
  it("renders Retry on the tail error row even when latestKey points to the user message, and dispatches non-duplicating manual continuation", async () => {
    sentCommands.length = 0;
    nextCommandOutcome = { _tag: "Success", value: { sequence: 1 } };
    let resolveInFlight!: (value: MockCommandOutcome) => void;
    pendingCommand = new Promise<MockCommandOutcome>((resolve) => {
      resolveInFlight = resolve;
    });

    const envId = EnvironmentId.make("env-e36");
    const userRow = timelineItem("user-e36", 1, undefined, {
      type: "user_message",
      text: "ERR500 trigger model failure",
    });
    const errorRow = failedErrorRow("err-e36", 2, "provider_error");
    const items = [userRow, errorRow];

    // Confirm latestKey is on userRow (NOT errorRow), reproducing Blocker 1's exact condition:
    expect(timelineReadAnchor(errorRow)).toBeNull();
    expect(latestRetryableErrorKey(items, false)).toBe(timelineItemKey(errorRow));

    function Harness() {
      const { retryFailedRun } = useTimelineRuntimeRequestResponder(envId);
      return renderTimelineRows({
        items,
        hasNewer: false,
        environmentId: envId,
        onRetryRun: retryFailedRun,
      });
    }

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <Harness />
      </GTProvider>,
    );

    const retryBtn = screen.getByRole("button", { name: "Retry" });
    await expect.element(retryBtn).toBeVisible();

    await userEvent.click(retryBtn);
    await vi.waitFor(() => expect(sentCommands).toHaveLength(1));
    await expect.element(retryBtn).toBeDisabled();

    expect(sentCommands[0]).toMatchObject({
      environmentId: envId,
      input: {
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        threadId: errorRow.threadId,
        text: "",
        attachments: [],
        manualContinuationOfRunId: errorRow.runId,
        dispatchMode: { type: "start_immediately" },
      },
    });

    resolveInFlight({ _tag: "Success", value: { sequence: 2 } });
    pendingCommand = null;
    await expect.element(retryBtn).toBeEnabled();
    expect(screen.container.querySelector('[role="alert"]')).toBeNull();
  });

  it("hides Retry when a newer message supersedes the failure, when hasNewer is true, or for non-retryable failures", async () => {
    const envId = EnvironmentId.make("env-e36");
    const userRow = timelineItem("user-1", 1, undefined, { type: "user_message", text: "First" });
    const errRow = failedErrorRow("err-1", 2, "provider_error");
    const recoveryUser = timelineItem("user-2", 3, undefined, {
      type: "user_message",
      text: "Recovery message",
    });

    expect(latestRetryableErrorKey([userRow, errRow, recoveryUser], false)).toBeNull();
    expect(latestRetryableErrorKey([userRow, errRow], true)).toBeNull();
    expect(
      latestRetryableErrorKey([userRow, failedErrorRow("e-perm", 2, "permission_error")], false),
    ).toBeNull();
    expect(
      latestRetryableErrorKey([userRow, failedErrorRow("e-val", 2, "validation_error")], false),
    ).toBeNull();
    expect(
      latestRetryableErrorKey([userRow, failedErrorRow("e-nr", 2, "provider_error", false)], false),
    ).toBeNull();
    expect(
      latestRetryableErrorKey(
        [userRow, failedErrorRow("e-null", 2, "provider_error", null, null)],
        false,
      ),
    ).toBeNull();

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div>
          {renderTimelineRows({
            items: [userRow, errRow, recoveryUser],
            hasNewer: false,
            environmentId: envId,
            onRetryRun: vi.fn(),
          })}
          {renderTimelineRows({
            items: [userRow, errRow],
            hasNewer: true,
            environmentId: envId,
            onRetryRun: vi.fn(),
          })}
        </div>
      </GTProvider>,
    );

    expect(screen.container.querySelectorAll("button")).toHaveLength(0);
  });

  it("surfaces clear inline alert feedback when Retry fails and clears it on a subsequent successful retry", async () => {
    sentCommands.length = 0;
    pendingCommand = null;
    nextCommandOutcome = { _tag: "Failure", cause: new Error("Server rejected continuation") };

    const envId = EnvironmentId.make("env-e36");
    const items = [
      timelineItem("user-fail", 1, undefined, { type: "user_message", text: "Fail me" }),
      failedErrorRow("err-fail", 2, "provider_error"),
    ];

    function Harness() {
      const { retryFailedRun } = useTimelineRuntimeRequestResponder(envId);
      return renderTimelineRows({
        items,
        hasNewer: false,
        environmentId: envId,
        onRetryRun: retryFailedRun,
      });
    }

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <Harness />
      </GTProvider>,
    );

    const retryBtn = screen.getByRole("button", { name: "Retry" });
    await userEvent.click(retryBtn);

    const alert = screen.getByRole("alert");
    await expect.element(alert).toBeVisible();
    await expect
      .element(alert)
      .toHaveTextContent("Could not retry this turn. Try sending your message again.");
    await expect.element(retryBtn).toBeEnabled();

    // Subsequent successful retry clears the alert
    nextCommandOutcome = { _tag: "Success", value: { sequence: 3 } };
    await userEvent.click(retryBtn);
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[role="alert"]')).toBeNull();
    });
  });
});
