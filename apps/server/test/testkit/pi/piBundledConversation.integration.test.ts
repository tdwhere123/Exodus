// @effect-diagnostics nodeBuiltinImport:off -- Test setup checks the bundled Pi artifact.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import { ExodusToolCategoryTag } from "../../../src/access/tool-policy/toolExposurePolicy.ts";
import * as McpToolAccess from "../../../src/transport/mcp/access/McpToolAccess.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";

import { fixture, launch, layer } from "./piGuardedSession.testkit.ts";
import { requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

it.live("delivers a first guarded turn with bundled launch defaults and no tool grant", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([{ chunks: [{ text: "Native fixture acknowledged." }] }], {
      bundledDefaults: true,
    });
    const session = yield* launch(pi);
    const question = "Acknowledge this isolated first-turn fixture.";
    yield* session.start(question);
    expect(yield* session.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    expect(pi.harness.endpoint.requests).toHaveLength(1);
    expect(pi.harness.endpoint.requests[0]?.rawBody).toContain(question);
  }).pipe(Effect.provide(layer)),
);

// A recording handler isolates the transport contract from the real history store.
it.live("round-trips one authorized Host tool result through bundled Pi to the model", () =>
  Effect.gen(function* () {
    const marker = "native-authorized-tool-result";
    let invocations = 0;
    const toolkit = Toolkit.make(
      Tool.make("exodus_thread_read", {
        description: "Read the synthetic current thread.",
        success: Schema.Struct({ excerpt: Schema.String }),
      }).annotate(ExodusToolCategoryTag, "conversation_core"),
    );
    const registrations = McpHttpServer.toolkitRegistration(
      toolkit,
      McpToolAccess.toLayer(toolkit, {
        exodus_thread_read: McpToolAccess.reads(() =>
          Effect.sync(() => {
            invocations += 1;
            return { excerpt: marker };
          }),
        ),
      }),
    );
    const id = "mcp__exodus__exodus_thread_read";
    const pi = yield* fixture(
      [
        { chunks: [{ toolCalls: [{ id: "native-read", name: id, arguments: {} }] }] },
        { chunks: [{ text: "Read completed." }] },
      ],
      { bundledDefaults: true, mcpTools: registrations },
    );
    const session = yield* launch(pi, { tools: [id] });
    yield* session.start("Read the synthetic thread once.");
    expect(yield* session.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    expect(invocations).toBe(1);
    expect(pi.harness.endpoint.requests).toHaveLength(2);
    expect(pi.harness.endpoint.requests[1]?.rawBody).toContain(marker);
  }).pipe(Effect.provide(layer)),
);
