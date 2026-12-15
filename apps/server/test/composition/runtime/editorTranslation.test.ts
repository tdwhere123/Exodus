import { expect, it } from "@effect/vitest";
import { BotId } from "@exodus/contracts/protocol/identity";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import { makeEditorTranslation } from "../../../src/composition/runtime/editorTranslation.ts";
import { makeSourceExtensions } from "../../../src/composition/runtime/sourceExtensions.ts";
import {
  DocumentExecutor,
  makeDocumentExecutor,
} from "../../../src/observation/documentExtensions.ts";
import {
  changeDocumentExtension as change,
  documentPackageDigest,
  getAuthorizedDocumentPackage,
} from "../../../src/observation/documentRegistry.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { insertBot } from "../../access/session/Authorization.testkit.ts";

const id = "local.selection";
const botId = BotId.make("bot:translator");
const release = (version: string, op: "lowercase" | "uppercase") => {
  const json = buildDocumentPackage({
    manifest: {
      apiVersion: 1,
      id,
      version,
      provides: { name: "document.extract", major: 1 },
      input: "document",
    },
    title: "Selection case",
    permissions: ["selection"],
    program: { apiVersion: 1, steps: [{ op }] },
    tests: [{ input: "Hello", expected: op === "lowercase" ? "hello" : "HELLO" }],
  });
  return { json, digest: documentPackageDigest(json) };
};
const original = release("1.0.0", "lowercase");
const replacement = release("2.0.0", "uppercase");

it.live.each(["revocation", "cancellation"] as const)(
  "discards an in-flight extraction on %s and releases the Cordis binding for a new selection",
  (reason) =>
    Effect.gen(function* () {
      yield* insertBot(botId);
      yield* change({ action: "installLocal", id, ...original, expectedRevision: 0 });
      yield* change({ action: "grant", id, botId, expectedRevision: 1 });
      yield* change({ action: "enable", id, expectedRevision: 2 });
      const authorized = ({ digest, json }: typeof original, revision: number) =>
        getAuthorizedDocumentPackage({ id, digest, botId, revision }).pipe(
          Effect.map((current) => current === json),
        );
      const initialGrant = authorized(original, 3);
      const worker = yield* makeDocumentExecutor();
      const extracted = yield* Deferred.make<string>();
      const deliver = yield* Deferred.make<void>();
      const inputs: string[] = [];
      const executor = DocumentExecutor.of({
        execute: Effect.fn("EditorTranslationFixture.execute")(function* (input) {
          if (input.operation === "run") inputs.push(input.text);
          const reply = yield* worker.execute(input);
          // Hold only delivery of the first real worker result, never worker shutdown.
          if (reply._tag === "run" && inputs.length === 1) {
            yield* Deferred.succeed(extracted, reply.text);
            yield* Deferred.await(deliver);
          }
          return reply;
        }),
      });
      const { translate } = yield* makeEditorTranslation(yield* makeSourceExtensions(), executor);
      const pending = yield* translate("# Hello old", initialGrant, original.json).pipe(
        Effect.forkScoped,
      );
      expect(yield* Deferred.await(extracted).pipe(Effect.timeout("8 seconds"))).toBe(
        "# hello old",
      );
      expect(yield* translate("# Hello competing", Effect.succeed(true))).toBeNull();
      expect(yield* translate("# Hello duplicate", initialGrant, original.json)).toBeNull();
      if (reason === "revocation") {
        yield* change({ action: "revoke", id, botId, expectedRevision: 3 });
        yield* Deferred.succeed(deliver, undefined);
        expect(yield* Fiber.join(pending)).toBeNull();
      } else {
        yield* Fiber.interrupt(pending);
        const exit = yield* Fiber.await(pending);
        expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
        expect(yield* translate("# Hello retry", initialGrant, original.json)).toBe(
          "# hello retry",
        );
      }
      expect(yield* translate("# Hello default", Effect.succeed(true))).toBe("你好 default");

      // Reusing the package id must not resurrect the old grant or its Cordis instance.
      const installed = yield* change({
        action: "installLocal",
        id,
        ...replacement,
        expectedRevision: reason === "revocation" ? 4 : 3,
      });
      const granted = yield* change({
        action: "grant",
        id,
        botId,
        expectedRevision: installed.revision,
      });
      const enabled = yield* change({ action: "enable", id, expectedRevision: granted.revision });
      expect(yield* translate("# Hello stale", initialGrant, original.json)).toBeNull();
      expect(
        yield* translate(
          "# Hello new",
          authorized(replacement, enabled.revision),
          replacement.json,
        ),
      ).toBe("# HELLO NEW");
      expect(inputs).toEqual(
        reason === "revocation"
          ? ["# Hello old", "# Hello new"]
          : ["# Hello old", "# Hello retry", "# Hello new"],
      );
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.live("binds an explicit compatible event decoder to the selected counter for one call", () =>
  Effect.gen(function* () {
    const { translate } = yield* makeEditorTranslation(
      yield* makeSourceExtensions(),
      yield* makeDocumentExecutor(),
    );
    const input = { name: "studio.events", major: 2 };
    const decoder = (id: string, field: string, major = 2) =>
      buildDocumentPackage({
        manifest: {
          apiVersion: 1,
          id,
          version: "1.0.0",
          input: "document",
          provides: { ...input, major },
        },
        permissions: ["selection"],
        title: "Events",
        program: { apiVersion: 1, steps: [{ op: "jsonField", field }] },
        tests: [{ input: JSON.stringify({ [field]: "ok" }), expected: "ok" }],
      });
    const counter = buildDocumentPackage({
      manifest: {
        apiVersion: 1,
        id: "studio.counter",
        version: "1.0.0",
        input,
        provides: { name: "studio.totals", major: 1 },
      },
      permissions: ["selection"],
      title: "Event counts",
      view: "lines",
      program: { apiVersion: 1, steps: [{ op: "countLines" }] },
      tests: [{ input: "ok\nok", expected: "2 × ok" }],
    });
    const data = JSON.stringify({ events: "bug\nok\nbug", alerts: "WARN\nWARN" });
    const count = (upstream?: string, allowed = true, text = data) =>
      translate(text, Effect.succeed(allowed), counter, upstream, false);
    const first = decoder("first.events", "events");
    expect(yield* count()).toBeNull();
    expect(yield* count(decoder("old.events", "events", 1))).toBeNull();
    expect(yield* count(first, false)).toBeNull();
    expect(yield* count(first)).toBe("2 × bug\n1 × ok");
    expect(yield* count(first, true, '{"events":"a","events":"b"}')).toBeNull();
    expect(yield* count(decoder("next.events", "alerts"))).toBe("2 × WARN");
    expect(yield* count()).toBeNull();
    expect(yield* count(first)).toBe("2 × bug\n1 × ok");
  }),
);
