import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  NodeId,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ProviderTurn } from "@exodus/contracts/execution";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import {
  capturePiTurnTreeRefs,
  findHistoricalPiForkSession,
  INITIAL_PI_SESSION_TREE_CURSOR,
  piForkBoundary,
  piForkEntry,
  piSessionHeaderNamesCwd,
  piSessionListing,
  piSessionTreeCursor,
  provePiStrictForkCut,
  walkPiBranch,
} from "../../../src/server/session/sessionTree.ts";

const PI_DRIVER = ProviderDriverKind.make("pi");
const THREAD_ID = ProviderThreadId.make("thread-session-tree-test");
const encodeJsonLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isProtocolError = Schema.is(ProviderAdapter.ProviderAdapterProtocolError);

const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1000);

const sessionMessage = (
  id: string,
  parentId: string | null,
  role: "user" | "assistant",
  seconds: number,
) => ({
  type: "message",
  id,
  parentId,
  timestamp: DateTime.formatIso(at(seconds)),
  message: { role, content: [] },
});

const makeTurn = (
  ordinal: number,
  nativeTurnRef: OrchestrationV2ProviderTurn["nativeTurnRef"],
  options?: {
    readonly status?: OrchestrationV2ProviderTurn["status"];
    readonly startedAt?: number | null;
    readonly completedAt?: number | null;
    readonly sessionFile?: string;
  },
): OrchestrationV2ProviderTurn => ({
  id: ProviderTurnId.make(`turn-${ordinal}`),
  providerThreadId: THREAD_ID,
  nodeId: NodeId.make(`node-${ordinal}`),
  runAttemptId: null,
  nativeTurnRef,
  ...(options?.sessionFile === undefined
    ? {}
    : {
        nativeThreadRef: {
          driver: PI_DRIVER,
          nativeId: options.sessionFile,
          strength: "strong",
        },
      }),
  ordinal,
  status: options?.status ?? "completed",
  startedAt:
    options?.startedAt === null ? null : at(options?.startedAt ?? Math.max(0, ordinal * 100)),
  completedAt:
    options?.completedAt === null
      ? null
      : at(options?.completedAt ?? Math.max(0, ordinal * 100 + 50)),
});

describe("Pi sessionTree", () => {
  it.effect("rejects a strict boundary that skips a later unprojected Pi user entry", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* fs.makeTempFileScoped();
      const ref = (nativeId: string) => ({
        driver: PI_DRIVER,
        nativeId,
        strength: "strong" as const,
      });
      const target = makeTurn(1, ref("first"), { sessionFile: file });
      const successor = makeTurn(2, ref("following"), { sessionFile: file });
      const prefix = [
        { type: "session", id: "native-session" },
        sessionMessage("first", null, "user", 110),
        sessionMessage("answer", "first", "assistant", 120),
      ];
      const write = (entries: ReadonlyArray<unknown>) =>
        fs.writeFileString(
          file,
          [...prefix, ...entries].map((entry) => encodeJsonLine(entry)).join("\n"),
        );
      yield* write([sessionMessage("following", "answer", "user", 210)]);
      assert.equal(
        (yield* provePiStrictForkCut(target, [target, successor])).boundary.entryId,
        "following",
      );
      yield* write([
        sessionMessage("unknown-later-user", "answer", "user", 180),
        sessionMessage("following", "unknown-later-user", "user", 210),
      ]);
      assert.isTrue(
        isProtocolError(yield* Effect.flip(provePiStrictForkCut(target, [target, successor]))),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
  it("parses session listings and rejects duplicate ids or malformed parent references", () => {
    const valid = piSessionListing({
      entries: [
        { type: "model_change", id: "root", parentId: null },
        sessionMessage("u1", "root", "user", 10),
        sessionMessage("a1", "u1", "assistant", 20),
      ],
      leafId: "a1",
    });
    assert.isNotNull(valid);
    assert.equal(valid?.leafId, "a1");
    assert.equal(valid?.entries.get("u1")?.isUserMessage, true);
    assert.equal(valid?.entries.get("u1")?.timestamp, 10_000);

    assert.isNull(piSessionListing({ entries: "not-an-array", leafId: null }));
    assert.isNull(piSessionListing({ entries: [], leafId: 42 }));
    assert.isNull(
      piSessionListing({
        entries: [
          { id: "dup", parentId: null },
          { id: "dup", parentId: null },
        ],
        leafId: "dup",
      }),
    );
    assert.isNull(
      piSessionListing({
        entries: [{ id: "bad-parent", parentId: 123 }],
        leafId: "bad-parent",
      }),
    );
  });

  it("walks only the active leaf ancestry and rejects cycles", () => {
    const branched = piSessionListing({
      entries: [
        sessionMessage("u1", null, "user", 10),
        sessionMessage("a1", "u1", "assistant", 20),
        sessionMessage("abandoned", "a1", "user", 30),
        sessionMessage("u2", "a1", "user", 40),
        sessionMessage("a2", "u2", "assistant", 50),
      ],
      leafId: "a2",
    })!;

    const fullWalk = walkPiBranch(branched.entries, branched.leafId, null);
    assert.deepEqual(fullWalk, {
      entryCount: 4,
      userEntryIds: ["u2", "u1"],
      reachedStop: true,
    });

    const partialWalk = walkPiBranch(branched.entries, branched.leafId, "a1");
    assert.deepEqual(partialWalk, {
      entryCount: 2,
      userEntryIds: ["u2"],
      reachedStop: true,
    });

    const cyclic = piSessionListing({
      entries: [sessionMessage("x", "y", "user", 10), sessionMessage("y", "x", "assistant", 20)],
      leafId: "x",
    })!;
    assert.isNull(walkPiBranch(cyclic.entries, cyclic.leafId, null));
  });

  it.effect("captures incremental turn refs, proves rewinds, and recovers from stale cursors", () =>
    Effect.gen(function* () {
      const seenSince: Array<string | null> = [];
      const initial = yield* capturePiTurnTreeRefs(INITIAL_PI_SESSION_TREE_CURSOR, (since) => {
        seenSince.push(since);
        return Effect.succeed({
          entries: [
            sessionMessage("u1", null, "user", 10),
            sessionMessage("a1", "u1", "assistant", 20),
          ],
          leafId: "a1",
        });
      });
      assert.deepEqual(seenSince, [null]);
      assert.deepEqual(initial.cursor, { lastKnownLeaf: "a1", stale: false });
      assert.deepEqual(initial.refs, {
        nativeTurnRef: { driver: PI_DRIVER, nativeId: "u1", strength: "strong" },
        leafId: "a1",
        retainedNativeTurnIds: undefined,
      });

      // Empty turn on the same leaf produces null nativeTurnRef.
      const emptyTurn = yield* capturePiTurnTreeRefs(initial.cursor, (since) => {
        seenSince.push(since);
        return Effect.succeed({ entries: [], leafId: "a1" });
      });
      assert.deepEqual(seenSince, [null, "a1"]);
      assert.isNull(emptyTurn.refs?.nativeTurnRef);

      // Failed read marks the cursor stale; the next capture reads the full tree and withholds a strong ref.
      const failed = yield* capturePiTurnTreeRefs(emptyTurn.cursor, () =>
        Effect.fail("temporary rpc error"),
      );
      assert.deepEqual(failed.cursor, { lastKnownLeaf: "a1", stale: true });
      assert.isNull(failed.refs);

      const recovered = yield* capturePiTurnTreeRefs(failed.cursor, (since) => {
        seenSince.push(since);
        return Effect.succeed({
          entries: [
            sessionMessage("u1", null, "user", 10),
            sessionMessage("a1", "u1", "assistant", 20),
            sessionMessage("u2", "a1", "user", 30),
            sessionMessage("a2", "u2", "assistant", 40),
          ],
          leafId: "a2",
        });
      });
      assert.deepEqual(seenSince, [null, "a1", null]);
      assert.deepEqual(recovered.cursor, { lastKnownLeaf: "a2", stale: false });
      assert.isUndefined(recovered.refs?.nativeTurnRef);

      // Rewinding to an earlier branch fetches the full tree and proves surviving turns when old leaf stays present.
      const rewound = yield* capturePiTurnTreeRefs(recovered.cursor, (since) => {
        seenSince.push(since);
        if (since === "a2") {
          return Effect.succeed({ entries: [], leafId: "u1-branch" });
        }
        return Effect.succeed({
          entries: [
            sessionMessage("u1", null, "user", 10),
            sessionMessage("a1", "u1", "assistant", 20),
            sessionMessage("u2", "a1", "user", 30),
            sessionMessage("a2", "u2", "assistant", 40),
            sessionMessage("u1-branch", "u1", "assistant", 50),
          ],
          leafId: "u1-branch",
        });
      });
      assert.deepEqual(seenSince, [null, "a1", null, "a2", null]);
      assert.deepEqual(rewound.refs?.retainedNativeTurnIds, ["u1"]);

      // Replacement trees where the previous leaf is absent cannot prove a rewind.
      const replaced = yield* capturePiTurnTreeRefs(
        piSessionTreeCursor({ leafId: "old-leaf" }),
        (since) => {
          if (since === "old-leaf") {
            return Effect.succeed({ entries: [], leafId: "fresh-u1" });
          }
          return Effect.succeed({
            entries: [sessionMessage("fresh-u1", null, "user", 60)],
            leafId: "fresh-u1",
          });
        },
      );
      assert.isUndefined(replaced.refs?.retainedNativeTurnIds);
    }),
  );

  it.effect(
    "derives fork boundaries and resolves uncaptured cut points within timestamp windows",
    () =>
      Effect.gen(function* () {
        const t1 = makeTurn(
          1,
          { driver: PI_DRIVER, nativeId: "u1", strength: "strong" },
          {
            startedAt: 0,
            completedAt: 50,
            sessionFile: "/sessions/a.jsonl",
          },
        );
        const t2Empty = makeTurn(2, null, { sessionFile: "/sessions/a.jsonl" });
        const t3Uncaptured = makeTurn(
          3,
          { driver: PI_DRIVER, nativeId: "synthetic-3", strength: "weak" },
          { startedAt: 150, completedAt: 200, sessionFile: "/sessions/a.jsonl" },
        );
        const t4OtherSession = makeTurn(
          4,
          { driver: PI_DRIVER, nativeId: "u4", strength: "strong" },
          { startedAt: 210, completedAt: 250, sessionFile: "/sessions/b.jsonl" },
        );

        assert.deepEqual(
          piForkBoundary({
            target: { type: "provider_turn", providerTurn: t1 },
            providerThreadTurns: [t1, t2Empty, t4OtherSession],
            sessionFile: "/sessions/a.jsonl",
          }),
          { type: "nothing" },
        );

        const boundary = piForkBoundary({
          target: { type: "provider_turn", providerTurn: t1 },
          providerThreadTurns: [t1, t2Empty, t3Uncaptured, t4OtherSession],
          sessionFile: "/sessions/a.jsonl",
        });
        assert.equal(boundary.type, "uncaptured");
        if (boundary.type !== "uncaptured") return;

        const tree = {
          entries: [
            sessionMessage("u1", null, "user", 10),
            sessionMessage("a1", "u1", "assistant", 20),
            sessionMessage("u2", "a1", "user", 110),
            sessionMessage("a2", "u2", "assistant", 120),
            sessionMessage("steer2", "a2", "user", 130),
            sessionMessage("a2b", "steer2", "assistant", 140),
          ],
          leafId: "a2b",
        };
        const resolved = yield* piForkEntry(boundary, at(0), Effect.succeed(tree));
        assert.equal(resolved, "u2");

        // Strong boundary does not read entries.
        let readCalls = 0;
        const strongBoundary = piForkBoundary({
          target: { type: "thread_start" },
          providerThreadTurns: [t1],
        });
        const strongEntry = yield* piForkEntry(
          strongBoundary as Exclude<typeof strongBoundary, { type: "nothing" }>,
          at(0),
          Effect.sync(() => {
            readCalls += 1;
            return tree;
          }),
        );
        assert.equal(strongEntry, "u1");
        assert.equal(readCalls, 0);

        // Missing user entry in the narrow window fails with a protocol error.
        const narrowBoundary = piForkBoundary({
          target: { type: "provider_turn", providerTurn: t1 },
          providerThreadTurns: [
            t1,
            makeTurn(
              2,
              { driver: PI_DRIVER, nativeId: "synthetic-2", strength: "weak" },
              {
                startedAt: 60,
                completedAt: 100,
              },
            ),
          ],
        });
        assert.equal(narrowBoundary.type, "uncaptured");
        if (narrowBoundary.type !== "uncaptured") return;
        const error = yield* piForkEntry(narrowBoundary, at(0), Effect.succeed(tree)).pipe(
          Effect.flip,
        );
        assert.isTrue(isProtocolError(error));
      }),
  );

  it.effect("checks session header cwd and recovers historical sibling session files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const matching = `${dir}/matching.jsonl`;
      const mismatched = `${dir}/mismatched.jsonl`;
      const noHeader = `${dir}/no-header.jsonl`;

      yield* fs.writeFileString(
        matching,
        `${encodeJsonLine({ type: "session", version: 3, cwd: `${dir}/repo` })}\n`,
      );
      yield* fs.writeFileString(
        mismatched,
        `${encodeJsonLine({ type: "session", version: 3, cwd: `${dir}/other` })}\n`,
      );
      yield* fs.writeFileString(noHeader, "\n");

      assert.isTrue(yield* piSessionHeaderNamesCwd(matching, `${dir}/repo`));
      assert.isFalse(yield* piSessionHeaderNamesCwd(mismatched, `${dir}/repo`));
      const undecodable = `${dir}/malformed.jsonl`;
      yield* fs.writeFileString(undecodable, "{broken");
      const invalidUtf8 = `${dir}/invalid-utf8.jsonl`;
      const valid = new TextEncoder().encode(
        encodeJsonLine({ type: "session", cwd: `${dir}/repo`, data: "Z" }),
      );
      valid[valid.lastIndexOf(90)] = 255;
      yield* fs.writeFile(invalidUtf8, valid);
      for (const file of [noHeader, undecodable, invalidUtf8, `${dir}/missing.jsonl`]) {
        const failure = yield* Effect.flip(piSessionHeaderNamesCwd(file, `${dir}/repo`));
        assert.equal(failure._tag, "ProviderAdapterProtocolError");
      }

      // Recover historical fork session only when both target and boundary lie in-window on one branch.
      const oldFile = `${dir}/001_old.jsonl`;
      const wrongBranchFile = `${dir}/002_wrong.jsonl`;
      const currentFile = `${dir}/003_current.jsonl`;
      const header = { type: "session", version: 3 };
      const writeJsonl = (file: string, rows: ReadonlyArray<unknown>) =>
        fs.writeFileString(
          file,
          [header, ...rows].map((row) => encodeJsonLine(row)).join("\n") + "\n",
        );

      yield* writeJsonl(oldFile, [
        sessionMessage("u1", null, "user", 10),
        sessionMessage("a1", "u1", "assistant", 20),
        sessionMessage("u2", "a1", "user", 110),
        sessionMessage("a2", "u2", "assistant", 120),
      ]);
      yield* writeJsonl(wrongBranchFile, [
        sessionMessage("u1", null, "user", 10),
        sessionMessage("u2", null, "user", 110),
      ]);
      yield* writeJsonl(currentFile, [sessionMessage("u3", null, "user", 200)]);

      const targetTurn = makeTurn(
        1,
        { driver: PI_DRIVER, nativeId: "u1", strength: "strong" },
        {
          startedAt: 0,
          completedAt: 50,
        },
      );
      const boundaryTurn = makeTurn(
        2,
        { driver: PI_DRIVER, nativeId: "u2", strength: "strong" },
        {
          startedAt: 100,
          completedAt: 145,
        },
      );
      const boundary = piForkBoundary({
        target: { type: "provider_turn", providerTurn: targetTurn },
        providerThreadTurns: [targetTurn, boundaryTurn],
      });
      assert.equal(boundary.type, "entry");
      if (boundary.type !== "entry") return;

      const recovered = yield* findHistoricalPiForkSession(currentFile, boundary);
      assert.equal(recovered, oldFile);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
