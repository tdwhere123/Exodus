import { expect, it } from "@effect/vitest";
import type { DocumentServiceManifest } from "@exodus/observation-core/extension";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import { extractDocument } from "../../../src/composition/runtime/documentProviders/extract.ts";
import { translateDocument } from "../../../src/composition/runtime/documentProviders/translate.ts";
import { makeDocumentServices } from "../../../src/composition/runtime/documentServices.ts";
import { makeSourceExtensions } from "../../../src/composition/runtime/sourceExtensions.ts";

// Compile either provider independently from the repository root with no Host imports.
// node_modules/.bin/effect-tsgo tsrs --ignoreConfig --strict --target ESNext --module NodeNext --skipLibCheck --outDir "$(mktemp -d)" apps/server/src/composition/runtime/documentProviders/extract.ts
const extract = extractDocument.provides;
const translate = translateDocument.provides;
const settings = { format: "markdown" };
const dictionary = { glossary: { Hello: "你好" } };
const access = { authorize: () => Effect.void, read: Effect.succeed("# Hello!") };

it.live("keeps a declared dependency pinned until an explicit compatible replacement", () =>
  Effect.gen(function* () {
    const docs = makeDocumentServices(yield* makeSourceExtensions());
    const translator = docs.install(translateDocument, dictionary);
    yield* Effect.promise(() => expect(translator.ready()).rejects.toThrow("not active"));
    const original = docs.install(extractDocument, settings);
    yield* Effect.promise(() => docs.select(extract, extractDocument.id));
    yield* Effect.promise(() => docs.select(translate, translateDocument.id));
    const alternate = docs.install(
      {
        ...extractDocument,
        id: "local.plain",
        version: "2.0.1",
        activate: () => (text) => text.trim(),
      },
      settings,
      "plain-copy",
    );
    docs.install(
      {
        ...extractDocument,
        id: "local.incompatible",
        provides: { ...extract, major: 2 },
      },
      settings,
    );
    docs.install({ ...extractDocument, id: "local.circular", input: translate }, settings);
    expect(docs.discover()).toContainEqual(
      expect.objectContaining({
        id: "local.plain",
        instanceId: "plain-copy",
        version: "2.0.1",
        provides: extract,
      }),
    );
    yield* Effect.promise(async () => {
      await expect(docs.select(extract, "unknown")).rejects.toMatchObject({ reason: "missing" });
      await expect(docs.select(extract, "local.incompatible")).rejects.toMatchObject({
        reason: "incompatible",
      });
      await expect(docs.select(extract, "local.circular")).rejects.toMatchObject({
        reason: "incompatible",
      });
    });
    expect(yield* docs.call(translate, access)).toBe("你好!");
    yield* Effect.promise(() => docs.select(extract, "local.plain", "plain-copy"));
    yield* Effect.promise(original.stop);
    expect(yield* docs.call(translate, access)).toBe("# 你好!");
    yield* Effect.promise(alternate.stop);
    expect(yield* Effect.flip(docs.call(translate, access))).toMatchObject({
      reason: "unavailable",
    });
    expect(yield* Effect.flip(docs.call(extract, access))).toMatchObject({ reason: "missing" });
    docs.install(extractDocument, settings);
    yield* Effect.promise(() => docs.select(extract, extractDocument.id));
    expect(yield* docs.call(translate, access)).toBe("你好!");
  }),
);

it.live("checks the original caller on direct reads, delegated reads and return", () =>
  Effect.gen(function* () {
    const docs = makeDocumentServices(yield* makeSourceExtensions());
    let permitted = true;
    let reads = 0;
    const grant = (caller: string) => ({
      authorize: (manifest: DocumentServiceManifest) =>
        Effect.suspend(() =>
          manifest.id === extractDocument.id && (caller !== "A" || !permitted)
            ? Effect.fail("denied")
            : Effect.void,
        ),
      read: Effect.sync(() => {
        reads++;
        return "# Hello!";
      }),
    });
    docs.install(extractDocument, settings);
    yield* Effect.promise(() => docs.select(extract, extractDocument.id));
    docs.install(
      {
        ...translateDocument,
        activate(config, context) {
          const translateText = translateDocument.activate(config, context);
          return (text) => {
            permitted = false;
            return translateText(text);
          };
        },
      },
      dictionary,
    );
    yield* Effect.promise(() => docs.select(translate, translateDocument.id));
    for (const service of [extract, translate]) {
      expect(yield* Effect.flip(docs.call(service, grant("B")))).toBe("denied");
    }
    expect(reads).toBe(0);
    expect(yield* docs.call(extract, grant("A"))).toBe("Hello!");
    expect(yield* Effect.flip(docs.call(translate, grant("A")))).toBe("denied");
    expect(yield* Effect.flip(docs.call(extract, grant("A")))).toBe("denied");
    expect(reads).toBe(2);
  }),
);

it.live("withholds an upstream result from the consumer when its grant is revoked in flight", () =>
  Effect.gen(function* () {
    const docs = makeDocumentServices(yield* makeSourceExtensions());
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let permitted = true;
    const forwarded: string[] = [];
    docs.install(
      {
        ...extractDocument,
        activate: () => (text) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
            return text;
          }),
      },
      settings,
    );
    docs.install(
      {
        ...translateDocument,
        activate: () => (text) => {
          forwarded.push(text);
          return text;
        },
      },
      dictionary,
    );
    yield* Effect.promise(() => docs.select(extract, extractDocument.id));
    yield* Effect.promise(() => docs.select(translate, translateDocument.id));
    const authorized = {
      authorize: (manifest: DocumentServiceManifest) =>
        Effect.suspend(() =>
          manifest.id === extractDocument.id && !permitted ? Effect.fail("denied") : Effect.void,
        ),
      read: Effect.succeed("private selection"),
    };
    const pending = yield* docs.call(translate, authorized).pipe(Effect.result, Effect.forkScoped);
    yield* Deferred.await(entered);
    permitted = false;
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.join(pending)).toMatchObject({ _tag: "Failure", failure: "denied" });
    expect(forwarded).toEqual([]);
    permitted = true;
    expect(yield* docs.call(translate, authorized)).toBe("private selection");
    expect(forwarded).toEqual(["private selection"]);
  }),
);

it.live("withdraws in-flight material on configuration change and releases each activation", () =>
  Effect.gen(function* () {
    const released: string[] = [];
    yield* Effect.scoped(
      Effect.gen(function* () {
        const docs = makeDocumentServices(yield* makeSourceExtensions());
        const source = docs.install(
          {
            ...extractDocument,
            activate(config, context) {
              context.onDispose(() => {
                released.push(config.format);
              });
              return extractDocument.activate(config, context);
            },
          },
          settings,
        );
        yield* Effect.promise(() => docs.select(extract, extractDocument.id));
        docs.install(translateDocument, dictionary);
        yield* Effect.promise(() => docs.select(translate, translateDocument.id));
        yield* Effect.promise(() => expect(source.update({ format: "unknown" })).rejects.toThrow());
        expect(yield* docs.call(translate, access)).toBe("你好!");
        const changed = docs.call(translate, {
          ...access,
          read: Effect.promise(() => source.update({ format: "text" })).pipe(
            Effect.andThen(access.read),
          ),
        });
        expect(yield* Effect.flip(changed)).toMatchObject({ reason: "changed" });
        expect(released).toEqual(["markdown"]);
        expect(yield* docs.call(translate, access)).toBe("# 你好!");
      }),
    );
    expect(released).toEqual(["markdown", "text"]);
  }),
);

it.live("rejects overlapping replacements and stop until the old binding drains", () =>
  Effect.gen(function* () {
    const docs = makeDocumentServices(yield* makeSourceExtensions());
    docs.install(extractDocument, settings);
    const second = docs.install({ ...extractDocument, id: "local.second" }, settings);
    docs.install({ ...extractDocument, id: "local.third" }, { format: "text" });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    docs.install(
      {
        ...translateDocument,
        activate(config, context) {
          context.onDispose(() => {
            entered.resolve();
            return release.promise;
          });
          return translateDocument.activate(config, context);
        },
      },
      dictionary,
    );
    yield* Effect.promise(async () => {
      await docs.select(extract, extractDocument.id);
      await docs.select(translate, translateDocument.id);
      const changing = docs.select(extract, "local.second");
      try {
        await entered.promise;
        await expect(docs.select(extract, "local.third")).rejects.toMatchObject({
          reason: "changed",
        });
        await expect(second.stop()).rejects.toMatchObject({ reason: "changed" });
      } finally {
        release.resolve();
        await changing;
      }
      await docs.select(extract, "local.third");
      await docs.select(extract, "local.third");
    });
    expect(yield* docs.call(translate, access)).toBe("# 你好!");
  }).pipe(Effect.scoped),
);

it.live("reserves the instance identity until Cordis finishes stopping its provider", () =>
  Effect.gen(function* () {
    const docs = makeDocumentServices(yield* makeSourceExtensions());
    const release = Promise.withResolvers<void>();
    const original = docs.install(
      {
        ...extractDocument,
        activate(config, context) {
          context.onDispose(() => release.promise);
          return extractDocument.activate(config, context);
        },
      },
      settings,
    );
    yield* Effect.promise(async () => {
      await docs.select(extract, extractDocument.id);
      const stopping = original.stop();
      try {
        expect(() => docs.install(extractDocument, settings)).toThrow("already installed");
      } finally {
        release.resolve();
        await stopping;
      }
      docs.install(extractDocument, settings);
      await docs.select(extract, extractDocument.id);
    });
    expect(yield* docs.call(extract, access)).toBe("Hello!");
  }).pipe(Effect.scoped),
);
