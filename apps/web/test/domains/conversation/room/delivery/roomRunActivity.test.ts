import { roomMemberKey } from "@exodus/client-runtime/protocol/projection";
import {
  NodeId,
  PositiveInt,
  ProjectId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";
import {
  projectRoomDeliveryRuns,
  projectRoomMessageDeliveries,
} from "~/domains/conversation/room/delivery/roomDeliveryController";
import {
  adaId,
  linId,
  makeDelivery,
  makeRoomMember,
  makeRoomState,
  makeRun,
  message,
  roomId,
} from "./roomDeliveryFixtures";

type Projection = Parameters<typeof projectRoomDeliveryRuns>[0];
const a = makeRun(adaId),
  b = makeRun(linId);
const turn = (run: typeof a, ordinal = 1) => ({
  id: ProviderTurnId.make(run.id + "-" + ordinal),
  runAttemptId: run.activeAttemptId,
  status: "running" as const,
  ordinal: PositiveInt.make(ordinal),
});
const node = (run: typeof a, kind: Projection["nodes"][number]["kind"]) => ({
  id: NodeId.make(run.id + "-" + kind),
  kind,
  runId: run.id,
  threadId: run.threadId,
  status: "running" as const,
  runtimeRequestId: null,
  providerTurnId: turn(run).id,
});
const input: Projection = {
  runs: [a, b],
  providerTurns: [turn(a), turn(b)],
  nodes: [node(a, "tool_call"), node(a, "assistant_message"), node(b, "assistant_message")],
  runtimeRequests: [],
};

it("attributes the two visible phases to the right active runs and emits no text or tool detail", () => {
  const echoed = input.nodes.map((n) => ({
    ...n,
    text: "private thoughts",
    toolName: "private connector",
    arguments: { path: "private path" },
    output: "private result",
  }));
  expect(projectRoomDeliveryRuns({ ...input, nodes: echoed })).toEqual([
    { ...a, activity: "using_tool" },
    { ...b, activity: "replying" },
  ]);
});

it("never infers activity from a queued, waiting, final, superseded, or unrelated event", () => {
  const check = (patch: Partial<Projection>) =>
    projectRoomDeliveryRuns({
      ...input,
      runs: [a],
      nodes: [node(a, "tool_call")],
      providerTurns: [turn(a)],
      ...patch,
    })[0]?.activity;
  for (const status of [
    "queued",
    "waiting",
    "completed",
    "interrupted",
    "failed",
    "cancelled",
  ] as const)
    expect(check({ runs: [{ ...a, status }] })).toBeUndefined();
  for (const status of ["waiting", "completed", "pending", "failed"] as const)
    expect(check({ nodes: [{ ...node(a, "tool_call"), status }] })).toBeUndefined();
  expect(check({ providerTurns: [{ ...turn(a), status: "completed" }] })).toBeUndefined();
  expect(
    check({ providerTurns: [{ ...turn(a), runAttemptId: RunAttemptId.make("old") }] }),
  ).toBeUndefined();
  expect(check({ providerTurns: [turn(a), turn(a, 2)] })).toBeUndefined();
  expect(
    check({ nodes: [{ ...node(a, "assistant_message"), threadId: b.threadId }] }),
  ).toBeUndefined();
  expect(check({ nodes: [node(a, "reasoning"), node(a, "root_turn")] })).toBeUndefined();
});

it("gives an actionable approval priority; never shows stale tool activity once it resolves", () => {
  const requestId = RuntimeRequestId.make("request-a");
  const n = { ...node(a, "approval_request"), runtimeRequestId: requestId };
  const request: Projection["runtimeRequests"][number] = {
    id: requestId,
    nodeId: n.id,
    providerTurnId: turn(a).id,
    kind: "command",
    status: "pending",
    responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("s") },
  };
  expect(
    projectRoomDeliveryRuns({
      ...input,
      nodes: [...input.nodes, n],
      runtimeRequests: [request],
    })[0],
  ).toEqual({ ...a, approvalRequestIds: [requestId] });
  expect(
    projectRoomDeliveryRuns({
      ...input,
      nodes: [{ ...node(a, "tool_call"), status: "completed" }],
      runtimeRequests: [{ ...request, status: "resolved" }],
    })[0],
  ).toEqual(a);
});

it("withdraws live progress on invalid binding, lost project grant, or removed member", () => {
  const d = makeDelivery(adaId, "native_accepted"),
    state = makeRoomState([d]),
    bind = state.bindings[d.bindingId]!;
  const runs = new Map([[a.threadId, projectRoomDeliveryRuns(input)]]);
  const phase = (s: typeof state) =>
    projectRoomMessageDeliveries(s, roomId, message.messageId, runs)[0]?.run?.activity;
  expect(phase(state)).toBe("using_tool");
  expect(
    phase({
      ...state,
      rooms: {
        ...state.rooms,
        [roomId]: { ...state.rooms[roomId]!, projectId: ProjectId.make("replacement") },
      },
    }),
  ).toBeUndefined();
  expect(
    phase({
      ...state,
      roomMembers: {
        ...state.roomMembers,
        [roomMemberKey(roomId, adaId)]: makeRoomMember(adaId, "removed"),
      },
    }),
  ).toBeUndefined();
  expect(
    phase({
      ...state,
      bindings: {
        ...state.bindings,
        [bind.bindingId]: { ...bind, status: "invalidated", invalidationReason: "withdrawn" },
      },
    }),
  ).toBeUndefined();
  expect(
    phase({
      ...state,
      bindings: {
        ...state.bindings,
        [bind.bindingId]: { ...bind, projectId: ProjectId.make("ungranted") },
      },
    }),
  ).toBeUndefined();
});
