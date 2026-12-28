import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  EnvironmentId,
  RequestId,
  RuntimeRequestId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import { Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { ConnectedRoomDeliveryStrip } from "~/domains/conversation/room/delivery/ConnectedRoomDeliveryStrip";
import { AttentionItemActions } from "~/domains/work/attention/AttentionItemActions";
import { projectAttention } from "~/domains/work/attention/attentionController";
import { render } from "../../../../render";
import {
  attentionThread,
  emptyObservation,
  runtimeRequest,
} from "../../../work/attention/attentionFixtures";
import {
  adaId,
  linId,
  makeDelivery,
  makeInvitationState,
  makeRoomState,
  makeRun,
  roomId,
  message,
} from "./roomDeliveryFixtures";

const environmentId = EnvironmentId.make("room-approval-test");
const people = [adaId, linId] as const;
const domain = makeRoomState(people.map((id) => makeDelivery(id, "native_accepted")));
const decided = Atom.make<readonly RuntimeRequestId[]>([]);
const registry = AtomRegistry.make();
const active = Atom.make(true);
const state = { canOperate: true, domain };

function threadFor(threadId: ThreadId, resolved: readonly RuntimeRequestId[], inProgress = true) {
  const bot = people.find((id) => makeRun(id).threadId === threadId)!;
  const run = makeRun(bot, inProgress ? "running" : "completed");
  const id = RuntimeRequestId.make(`request-${bot}`);
  const request = runtimeRequest("permission", {
    id,
    status: resolved.includes(id) ? "resolved" : "pending",
    providerTurnId: `turn-${bot}`,
  });
  const thread = attentionThread("room_member", [request]);
  const approvals = thread
    .approvals!.filter(() => request.status === "pending")
    .map((r) => ({ ...r, title: `Review ${bot}'s fixture` }));
  return {
    thread: { ...thread, id: threadId, approvals },
    approvals,
    projection: {
      runs: [run],
      nodes: [
        {
          id: request.nodeId,
          kind: "approval_request",
          status: request.status === "pending" ? "waiting" : "completed",
          runtimeRequestId: id,
          threadId,
          runId: run.id,
          providerTurnId: request.providerTurnId,
        },
        {
          id: `event-${bot}`,
          kind: bot === adaId ? "tool_call" : "assistant_message",
          status: inProgress ? "running" : "completed",
          threadId,
          runId: run.id,
          providerTurnId: request.providerTurnId,
          runtimeRequestId: null,
          text: "PRIVATE MODEL DETAIL",
          args: { path: "PRIVATE TOOL PATH" },
          output: "PRIVATE TOOL RESULT",
        },
      ],
      providerTurns: [
        {
          id: request.providerTurnId,
          runAttemptId: run.activeAttemptId,
          ordinal: 1,
          status: inProgress ? "running" : "completed",
        },
      ],
      runtimeRequests: [request],
    },
  };
}
const structure = Atom.family((threadId: ThreadId) =>
  Atom.make((get) => ({ projection: threadFor(threadId, get(decided), get(active)).projection })),
);
const prompts = Atom.family((threadId: ThreadId) =>
  Atom.make((get) => ({
    approvals: [
      ...threadFor(threadId, get(decided)).approvals,
      {
        requestId: "wrong-run",
        requestKind: "permission",
        title: "Not this delivery",
        responseCapability: "live",
      },
    ],
    userInputs: [],
  })),
);
const sendResponse = vi.fn(
  async (input: {
    threadId: ThreadId;
    requestId: RuntimeRequestId;
    decision?: string | undefined;
  }) => {
    if (
      !people.some(
        (id) => makeRun(id).threadId === input.threadId && input.requestId === `request-${id}`,
      ) ||
      registry.get(decided).includes(input.requestId)
    )
      return false;
    registry.set(decided, [...registry.get(decided), input.requestId]);
    return true;
  },
);
vi.mock("~/environments/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/access")>()),
  useEnvironmentScope: () => state.canOperate,
  dispatchOrchestrationCommand: {},
  useOrchestrationCommand:
    () =>
    async ({ input }: { input: Parameters<typeof sendResponse>[0] }) => ({
      _tag: (await sendResponse(input)) ? "Success" : "Failure",
    }),
}));
vi.mock("~/environments/exodus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/exodus")>()),
  newExodusRequestId: () => RequestId.make("user-action"),
  useExodusDispatchCommand: () => vi.fn(),
}));
vi.mock("~/domains/conversation/room/delivery/roomDeliveryProjection", () => ({
  useRoomDeliveryProjection: () => ({ status: "ready", state: state.domain, error: null }),
}));
vi.mock("~/environments/threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/threads")>()),
  environmentThreadDetails: {
    quietThreadAtom: ({ threadId }: { threadId: ThreadId }) => structure(threadId),
    pendingRequestsAtom: ({ threadId }: { threadId: ThreadId }) => prompts(threadId),
  },
}));
initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function View({ inbox = true }: { inbox?: boolean }) {
  const done = useAtomValue(decided);
  const rows = projectAttention({
    domainState: domain,
    observationState: emptyObservation,
    threads: people.map((id) => threadFor(makeRun(id).threadId, done).thread),
  }).card.pendingItems;
  return (
    <>
      <section aria-label="Room">
        <ConnectedRoomDeliveryStrip
          environmentId={environmentId}
          roomId={roomId}
          messageId={message.messageId}
        />
      </section>
      {inbox && (
        <section aria-label="Inbox">
          {rows.map((row) => (
            <section aria-label={row.sourceLabel} key={row.id}>
              <AttentionItemActions
                row={row}
                dispatch={async (cmd) =>
                  cmd.channel === "orchestration" && sendResponse(cmd.envelope)
                }
              />
            </section>
          ))}
        </section>
      )}
    </>
  );
}
function wrap(inbox = true) {
  return (
    <RegistryContext.Provider value={registry}>
      <GTProvider locale="en" translations={{ en: {} }}>
        <View inbox={inbox} />
      </GTProvider>
    </RegistryContext.Provider>
  );
}

it("uses one request per Room member in the timeline and inbox, even with member details collapsed", async () => {
  state.canOperate = true;
  registry.set(active, true);
  registry.set(decided, []);
  sendResponse.mockClear();
  await using screen = await render(wrap(), { router: false });
  const room = screen.getByRole("region", { name: "Room", exact: true });
  const inbox = screen.getByRole("region", { name: "Inbox", exact: true });
  await expect.element(room.getByRole("button", { name: "Approve" }).first()).toBeVisible();
  await expect.element(room.getByText("Not this delivery")).not.toBeInTheDocument();
  const ada = (where: typeof room) => where.getByRole("region", { name: "Ada", exact: true });
  const lin = (where: typeof room) => where.getByRole("region", { name: "Lin", exact: true });
  await ada(room).getByRole("button", { name: "Approve" }).click();
  await expect.element(ada(inbox)).not.toBeInTheDocument();
  await expect.element(ada(room)).not.toBeInTheDocument();
  await expect.element(lin(room).getByRole("button", { name: "Approve" })).toBeVisible();
  await lin(inbox).getByRole("button", { name: "Deny" }).click();
  await expect.element(lin(room)).not.toBeInTheDocument();
  await expect.element(lin(inbox)).not.toBeInTheDocument();
  await expect.element(room.getByText("Ada: Using a tool · Lin replying")).toBeVisible();
  expect(room.element().textContent).not.toMatch(
    /PRIVATE MODEL DETAIL|PRIVATE TOOL PATH|PRIVATE TOOL RESULT/,
  );
  registry.set(active, false);
  await expect.element(room.getByRole("button")).not.toBeInTheDocument();
  expect(room.getByText("Completed", { exact: true }).elements()).toHaveLength(0);
  await expect.element(room.getByText("Ada: Using a tool · Lin replying")).not.toBeInTheDocument();
  expect(sendResponse).toHaveBeenCalledTimes(2);
  expect(sendResponse).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      threadId: makeRun(adaId).threadId,
      requestId: "request-ada",
      decision: "accept",
    }),
  );
  expect(sendResponse).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      threadId: makeRun(linId).threadId,
      requestId: "request-lin",
      decision: "decline",
    }),
  );
});

it("does not show request contents or decisions when the current session cannot operate", async () => {
  state.canOperate = false;
  registry.set(active, true);
  registry.set(decided, []);
  sendResponse.mockClear();
  try {
    await using screen = await render(wrap(false), { router: false });
    await expect
      .element(screen.getByText("Ada: Waiting for approval · Lin: Waiting for approval"))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    await expect.element(screen.getByText("Review ada's fixture")).not.toBeInTheDocument();
    expect(sendResponse).not.toHaveBeenCalled();
  } finally {
    state.canOperate = true;
  }
});

it("declines an invited peer's request in the Room without acting on any other member", async () => {
  const { state: invitationState, invitation } = makeInvitationState();
  state.domain = invitationState;
  registry.set(active, true);
  registry.set(decided, []);
  sendResponse.mockClear();
  try {
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <GTProvider locale="en" translations={{ en: {} }}>
          <ConnectedRoomDeliveryStrip
            messageId={invitation.messageId}
            environmentId={environmentId}
            roomId={roomId}
          />
        </GTProvider>
      </RegistryContext.Provider>,
      { router: false },
    );
    await expect.element(screen.getByText("Review ada's fixture")).toBeVisible();
    await expect.element(screen.getByText("Not this delivery")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Review lin's fixture")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Deny" }).click();
    await expect.element(screen.getByText("Review ada's fixture")).not.toBeInTheDocument();
    expect(sendResponse).toHaveBeenCalledTimes(1);
    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: makeRun(adaId).threadId,
        requestId: "request-ada",
        decision: "decline",
        answeredBy: { kind: "user" },
      }),
    );
  } finally {
    state.domain = domain;
  }
});
