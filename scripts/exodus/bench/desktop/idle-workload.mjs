// Called with the running synthetic app's authenticated, scoped RPC client; not a DB seeder.
import * as NodeAssert from "node:assert/strict";
export const labels = ["Aspen", "Birch", "Cedar", "Dune"].map((name, i) => ({
  name: "Bench " + name,
  input: "Idle fixture turn " + (i + 1),
  answer: "Idle fixture reply " + (i + 1),
}));
export function seedFour(
  Effect,
  Stream,
  Option,
  client,
  model,
  awaitCommittedRun,
  observeStage = () => {},
  boundedSnapshotProjection,
) {
  return Effect.gen(function* () {
    const readSnapshot = (threadId, minimumSequence) =>
      client["orchestration.subscribeThread"]({ threadId, acceptBoundedSnapshot: true }).pipe(
        Stream.filter((frame) => frame.kind === "snapshot"),
        Stream.runHead,
        Effect.timeout("5 seconds"),
        Effect.map((head) => {
          const snapshot = Option.getOrThrow(head);
          NodeAssert.ok(snapshot.snapshotSequence >= minimumSequence, "stale snapshot");
          const projection = boundedSnapshotProjection(snapshot);
          NodeAssert.strictEqual(projection.thread.id, threadId);
          return { projection, snapshotSequence: snapshot.snapshotSequence };
        }),
      );
    const rows = [];
    for (const [i, label] of labels.entries()) {
      const call = (command, payload) =>
        client["exodus.command.dispatch"]({
          requestId: "idle-" + command + "-" + i,
          expectedVersion: null,
          command,
          payload,
        }).pipe(
          Effect.map((r) => {
            NodeAssert.strictEqual(r.command, command);
            if (r.outcome.kind !== "success") {
              const error = r.outcome.error;
              if (
                command === "main.send" &&
                error?._tag === "configuration_unavailable" &&
                error.detail?._tag === "model_readiness" &&
                error.detail.reason === "model_unavailable"
              )
                observeStage("b8-history-send-model-unavailable");
              throw Error(command + " failed: " + error?._tag + "");
            }
            return r.outcome.value;
          }),
        );
      observeStage("b8-history-create");
      const created = yield* call("bot.create", {
        name: label.name,
        identityColor: "sage",
        defaultModel: model,
      });
      observeStage("b8-history-send");
      const sent = yield* call("main.send", { botId: created.bot.botId, text: label.input });
      NodeAssert.strictEqual(sent.conversationId, created.mainConversation.conversationId);
      // A send receipt exists before its outbox has materialized a native thread. Read no
      // replayable history until this exact command's persisted terminal event, never resend.
      observeStage("b8-history-commit");
      const committed = yield* Effect.promise(() =>
        awaitCommittedRun(sent.threadId, sent.messageId),
      );
      observeStage("b8-history-projection");
      const snapshot = yield* readSnapshot(sent.threadId, committed.sequence);
      const p = snapshot.projection;
      NodeAssert.ok(
        p.runs.some((r) => r.userMessageId === sent.messageId && r.status === "completed"),
        "terminal run not projected",
      );
      NodeAssert.deepStrictEqual(
        p.messages.filter((x) => x.role === "user").map((x) => x.text),
        [label.input],
      );
      NodeAssert.strictEqual(
        p.messages
          .filter((x) => x.role === "assistant" && !x.streaming)
          .map((x) => x.text)
          .join(""),
        label.answer,
      );
      rows.push({
        ...label,
        botId: created.bot.botId,
        conversationId: sent.conversationId,
        threadId: sent.threadId,
        messageId: sent.messageId,
        committedSequence: committed.sequence,
        snapshotSequence: snapshot.snapshotSequence,
      });
    }
    for (const k of ["botId", "conversationId", "threadId", "messageId"])
      NodeAssert.strictEqual(new Set(rows.map((r) => r[k])).size, 4);
    // Deliberately read all four distinct histories again AFTER the fourth completion to catch a
    // last-thread-wins binding or a stale projection indexed by one default conversation.
    observeStage("b8-history-replay");
    for (const r of rows) {
      const { projection: p } = yield* readSnapshot(r.threadId, r.snapshotSequence);
      NodeAssert.deepStrictEqual(
        p.messages.filter((x) => x.role === "user").map((x) => x.text),
        [r.input],
      );
      NodeAssert.strictEqual(
        p.messages
          .filter((x) => x.role === "assistant" && !x.streaming)
          .map((x) => x.text)
          .join(""),
        r.answer,
      );
    }
    return {
      rows,
      terminalTargets: rows.slice(0, 2).map(({ threadId }) => ({ threadId })),
      ttySessionsObserved: 0,
      memorySamples: [],
    };
  });
}
