import { foldDomainProjectionStream } from "@exodus/client-runtime/protocol/projection";
import { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";
import { CommandReceipt, type CommandEnvelope } from "@exodus/contracts/protocol/command";
import { ConversationId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { WorkSetForkRemoteFocusCommand } from "@exodus/contracts/work";
import type { ExecutionHostProfile } from "@exodus/contracts/host/execution-hosts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { ForkLayerView } from "~/domains/conversation/fork/connected/ForkLayerView";
import { render } from "../../../../render";

const at = "2026-12-01T00:00:00.000Z";
const id = ConversationId.make("fork-conversation");
const host: ExecutionHostProfile = {
  environmentId: EnvironmentId.make("host-2"),
  label: "Build machine",
  access: "peer_direct",
  presence: "online",
  os: null,
  arch: null,
  piReadiness: "ready",
  resources: null,
  projects: [{ projectId: ProjectId.make("site-1"), title: "Website" }],
};
const focus = {
  bindingId: "fork-binding",
  defaultTargetEnvironmentId: host.environmentId,
  defaultRemoteProjectId: "site-1",
};
const base = { botId: "bot", version: 1, createdAt: at, updatedAt: at };

const decodeItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeReceipt = Schema.decodeUnknownSync(CommandReceipt);

function snapshot(version: number) {
  return foldDomainProjectionStream([
    decodeItem({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: { streamId: "controller", sequence: version },
        bots: [
          {
            ...base,
            name: "Lin",
            avatar: null,
            identityColor: "sky",
            defaultModel: null,
            lifecycle: "active",
            isMain: true,
            deletionBarrierAt: null,
          },
        ],
        grants: [],
        conversations: [{ ...base, conversationId: id, kind: "fork" }],
        currentBindings: [],
        bindings: [
          {
            ...base,
            bindingId: "fork-binding",
            conversationId: id,
            kind: "bot_fork",
            generation: 1,
            projectId: null,
            threadId: "fork-thread",
            status: "valid",
            invalidationReason: null,
          },
        ],
        forks: [
          {
            ...base,
            version,
            forkConversationId: id,
            originConversationId: "main",
            originBindingId: "main-binding",
            originThreadId: "main-thread",
            originCutRunId: "cut",
            originTurnItemId: null,
            originDisplayOrder: null,
            mode: "native_fork",
            projectId: null,
            bindingId: "fork-binding",
            threadId: "fork-thread",
            modelOverride: null,
            handoffId: null,
            title: "Explore builds",
            status: "active",
            failureReason: null,
            ...(version === 2 ? { remoteFocus: { ...focus, updatedAt: at } } : {}),
          },
        ],
      },
    }),
  ]);
}

it("selects and clears a Worker default from Fork details and waits for projected changes", async () => {
  let next = 0;
  const dispatch = vi.fn(async (envelope: CommandEnvelope) =>
    decodeReceipt({
      command: envelope.command,
      requestId: envelope.requestId,
      receiptId: "receipt-" + next,
      createdAt: at,
      outcome: {
        kind: "success",
        value: { focus: next === 1 ? { ...focus, updatedAt: at } : null },
      },
    }),
  );
  const choices = {
    list: vi.fn(async () => [{ ...host, projects: [] }]),
    inspect: vi.fn(async () => host),
  };
  const view = (version: number) => (
    <ForkLayerView
      forkConversationId={id}
      onBack={vi.fn()}
      composerSlot={<div />}
      domainState={snapshot(version)}
      hostChoices={choices}
      onDispatchEnvelope={dispatch}
      createRequestId={() => "request-" + ++next}
    />
  );
  await using screen = await render(view(1), { router: false });
  await screen.getByRole("button", { name: "Branch details: Explore builds" }).click();
  expect(choices.list).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Choose host" }).click();
  await page.getByRole("button", { name: /Build machine/ }).click();
  expect(choices.inspect).toHaveBeenCalledExactlyOnceWith("host-2");
  expect(dispatch).not.toHaveBeenCalled();
  await page.getByRole("button", { name: /Website/ }).click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({
    command: WorkSetForkRemoteFocusCommand,
    requestId: "request-1",
    payload: focus,
  });
  await expect.element(page.getByText("Waiting for the location update…")).toBeVisible();
  await screen.rerender(view(2));
  await expect.element(page.getByText("host-2 · site-1")).toBeVisible();
  await page.getByRole("button", { name: "Use this computer" }).click();
  expect(dispatch).toHaveBeenLastCalledWith({
    command: WorkSetForkRemoteFocusCommand,
    requestId: "request-2",
    payload: {
      bindingId: "fork-binding",
      defaultTargetEnvironmentId: "local",
      defaultRemoteProjectId: null,
    },
  });
  await screen.rerender(view(3));
  await expect.element(page.getByText("This computer", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Use this computer" }))
    .not.toBeInTheDocument();
});
