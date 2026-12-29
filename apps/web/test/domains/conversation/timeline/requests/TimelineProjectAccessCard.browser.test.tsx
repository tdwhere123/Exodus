import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  ApproveProjectGrantRequestCommand,
  ProjectGrantRequest,
  RejectProjectGrantRequestCommand,
} from "@exodus/contracts/access";
import {
  BotId,
  ConversationId,
  ProjectGrantRequestId,
  ProjectId,
  ReceiptId,
  type RequestId,
} from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/ui/tokens.css";
import "~/ui/crate.css";
import zh from "~/i18n/translations/zh.json";
import { TimelineProjectAccessCard } from "~/domains/conversation/timeline/requests/TimelineProjectAccessCard";
import { render } from "../../../../render";

initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async (locale) => (locale === "zh" ? zh : {}),
});

const decodeRequest = Schema.decodeUnknownSync(ProjectGrantRequest);
const timestamp = "2026-12-22T05:00:00.000Z";
const BOT_ID = BotId.make("bot-12");
const CONV_ID = ConversationId.make("conv-12");
const REQ_ID = ProjectGrantRequestId.make("grant-req-folder-1");

function makePendingRequest(
  overrides: Partial<Parameters<typeof decodeRequest>[0]> = {},
): ProjectGrantRequest {
  return decodeRequest({
    requestId: REQ_ID,
    targetKind: "project_access",
    botId: BOT_ID,
    projectId: null,
    requestedWorkspaceRoot: "/home/tdwhere/vibe/Do-SOUL-Alaya",
    requestedAccess: "read",
    conversationId: CONV_ID,
    workItemId: null,
    status: "pending",
    reason: "Inspect brainstorm notes",
    decidedAt: null,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  });
}

function makeSuccessReceipt(envelope: Pick<CommandEnvelope, "requestId" | "command">) {
  return {
    receiptId: ReceiptId.make("rcpt-1"),
    requestId: envelope.requestId,
    command: envelope.command,
    outcome: { kind: "success", value: {} },
    createdAt: timestamp,
  };
}

describe("TimelineProjectAccessCard", () => {
  it.each(["missing", "unrelated"] as const)(
    "keeps read-only consent pending on a %s receipt and retries the exact same decision",
    async (fault) => {
      const successful = (envelope: CommandEnvelope) =>
        AsyncResult.success(makeSuccessReceipt(envelope));
      const dispatch = vi
        .fn(async (envelope: CommandEnvelope): Promise<ReturnType<typeof successful> | undefined> =>
          successful(envelope),
        )
        .mockImplementationOnce(async (envelope) =>
          fault === "missing"
            ? undefined
            : AsyncResult.success({
                ...makeSuccessReceipt(envelope),
                requestId: "another-decision" as RequestId,
              }),
        );
      await using _screen = await render(
        <GTProvider locale="en" translations={{}}>
          <TimelineProjectAccessCard
            request={makePendingRequest({ operation: "exodus_request_project_access" })}
            botName="Lin"
            projectPath="/projects/notes"
            isMainConversation
            onDispatchEnvelope={dispatch}
          />
        </GTProvider>,
        { router: false },
      );

      await userEvent.click(page.getByRole("button", { name: "Allow for project" }));
      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent("Decision not yet confirmed.");
      await expect.element(page.getByRole("button", { name: "Decline" })).toBeDisabled();
      await expect.element(page.getByText("Allowed Lin to access notes")).not.toBeInTheDocument();
      const confirm = page.getByRole("button", { name: "Check and retry original request" });
      await userEvent.click(confirm);

      expect(dispatch).toHaveBeenCalledTimes(2);
      expect(dispatch.mock.calls[0]?.[0].payload).toMatchObject({
        access: "read",
        requestId: REQ_ID,
        expectedVersion: 1,
      });
      expect(dispatch.mock.calls[0]?.[0]).toBe(dispatch.mock.calls[1]?.[0]);
      await expect.element(confirm).not.toBeInTheDocument();
      await expect.element(page.getByText("Allowed Lin to access notes")).toBeVisible();
    },
  );

  it("renders pending folder access request, toggles access, dispatches approval, and folds to receipt", async () => {
    const dispatch = vi.fn().mockImplementation(async (envelope) => makeSuccessReceipt(envelope));

    await using _screen = await render(
      <GTProvider locale="en" translations={{}}>
        <div data-exodus-shell="" data-exodus-theme="ember">
          <TimelineProjectAccessCard
            request={makePendingRequest()}
            botName="12"
            projectPath="/home/tdwhere/vibe/Do-SOUL-Alaya"
            isMainConversation
            onDispatchEnvelope={dispatch}
          />
        </div>
      </GTProvider>,
      { router: false },
    );

    await expect.element(page.getByText("12 requests access to Do-SOUL-Alaya")).toBeVisible();
    await expect.element(page.getByText("New folder")).toBeVisible();
    await expect.element(page.getByText("/home/tdwhere/vibe/Do-SOUL-Alaya")).toBeVisible();
    await expect.element(page.getByText("Inspect brainstorm notes")).toBeVisible();

    const readOnlyRadio = page.getByRole("radio", { name: "Read-only" });
    const readWriteRadio = page.getByRole("radio", { name: "Read & write" });
    await expect.element(readOnlyRadio).toHaveAttribute("aria-checked", "true");
    await expect.element(readWriteRadio).toHaveAttribute("aria-checked", "false");

    await userEvent.click(readWriteRadio);
    await expect.element(readWriteRadio).toHaveAttribute("aria-checked", "true");

    await userEvent.click(page.getByRole("button", { name: "Allow & continue" }));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      command: ApproveProjectGrantRequestCommand,
      payload: {
        requestId: REQ_ID,
        expectedVersion: 1,
        access: "work",
      },
    });

    await expect.element(page.getByText("Allowed 12 to access Do-SOUL-Alaya")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Allow & continue" }))
      .not.toBeInTheDocument();
  });

  it("dispatches decline and folds to declined receipt for an existing project in a non-main conversation", async () => {
    const dispatch = vi.fn().mockImplementation(async (envelope) => makeSuccessReceipt(envelope));

    await using _screen = await render(
      <GTProvider locale="en" translations={{}}>
        <div data-exodus-shell="" data-exodus-theme="ember">
          <TimelineProjectAccessCard
            request={makePendingRequest({
              projectId: ProjectId.make("proj-notes"),
              requestedWorkspaceRoot: "/work/notes",
            })}
            botName="Lin"
            projectPath="/work/notes"
            projectTitle="Notes"
            isMainConversation={false}
            onDispatchEnvelope={dispatch}
          />
        </div>
      </GTProvider>,
      { router: false },
    );

    await expect.element(page.getByText("Lin requests access to Notes")).toBeVisible();
    await expect.element(page.getByText("New folder")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Allow", exact: true })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Decline" }));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      command: RejectProjectGrantRequestCommand,
      payload: {
        requestId: REQ_ID,
        expectedVersion: 1,
      },
    });

    await expect.element(page.getByText("Declined folder access")).toBeVisible();
  });

  it("surfaces an alert and stays pending when dispatch fails", async () => {
    const dispatch = vi.fn().mockImplementation(async (envelope) => ({
      receiptId: ReceiptId.make("rcpt-err"),
      requestId: envelope.requestId,
      command: ApproveProjectGrantRequestCommand,
      outcome: { kind: "error", error: { _tag: "permission_denied" } },
      createdAt: timestamp,
    }));

    await using _screen = await render(
      <GTProvider locale="en" translations={{}}>
        <div data-exodus-shell="" data-exodus-theme="ember">
          <TimelineProjectAccessCard
            request={makePendingRequest()}
            botName="12"
            projectPath="/home/tdwhere/vibe/Do-SOUL-Alaya"
            isMainConversation
            onDispatchEnvelope={dispatch}
          />
        </div>
      </GTProvider>,
      { router: false },
    );

    await userEvent.click(page.getByRole("button", { name: "Allow & continue" }));
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "Could not approve folder access. Check that the folder is still available.",
      );
    await expect.element(page.getByRole("button", { name: "Allow & continue" })).toBeVisible();
  });
});

it("resumes a pending tool once without changing the project access level", async () => {
  const dispatch = vi.fn().mockImplementation(async (envelope) => makeSuccessReceipt(envelope));
  await using _screen = await render(
    <GTProvider locale="en" translations={{}}>
      <TimelineProjectAccessCard
        request={makePendingRequest({
          operation: "write",
          requestedAccess: "work",
          projectId: ProjectId.make("local"),
        })}
        botName="Orbit"
        projectPath="/local"
        isMainConversation={false}
        onDispatchEnvelope={dispatch}
      />
    </GTProvider>,
    { router: false },
  );
  await userEvent.click(page.getByRole("button", { name: "Allow once" }));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
    command: ApproveProjectGrantRequestCommand,
    payload: { once: true, access: "work", requestId: REQ_ID, expectedVersion: 1 },
  });
});
