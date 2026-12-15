import {
  acceptsServiceInput,
  parseDocumentPackage,
} from "@exodus/observation-core/documentPackage";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { EditorTranslation } from "../../execution/context/editorDisclosure.ts";
import type { DocumentExecutor } from "../../observation/documentExtensions.ts";
import { makeDocumentServices, DocumentServiceError } from "./documentServices.ts";
import { extractDocument } from "./documentProviders/extract.ts";
import { translateDocument } from "./documentProviders/translate.ts";

const unavailable = (cause: unknown) =>
  new DocumentServiceError({ service: "document.translate", reason: "unavailable", cause });

export const makeEditorTranslation = Effect.fn("EditorTranslation.open")(function* (
  host: Parameters<typeof makeDocumentServices>[0],
  executor: DocumentExecutor["Service"],
) {
  const docs = makeDocumentServices(host);
  const use = yield* Semaphore.make(1);
  const initialize = yield* Effect.cached(
    Effect.try({
      try: () => {
        docs.install(translateDocument, {
          glossary: {
            Hello: "你好",
            error: "错误",
            missing: "缺失",
            invalid: "无效",
            file: "文件",
            expected: "预期",
            value: "值",
            required: "必填",
          },
        });
        docs.install(extractDocument, { format: "markdown" });
      },
      catch: unavailable,
    }),
  );

  // Never switch the extraction binding under an in-flight request. Only a
  // trusted adapter enters Cordis. The package itself stays data in the worker.
  const translate = Effect.fn("EditorTranslation.translate")(function* <E, R>(
    text: string,
    authorized: Effect.Effect<boolean, E, R>,
    json?: string,
    provider?: string,
    translateTerms = true,
  ) {
    const authorize = () =>
      authorized.pipe(Effect.flatMap((ok) => (ok ? Effect.void : Effect.fail("denied" as const))));
    const call = Effect.gen(function* () {
      yield* authorize();
      yield* initialize;
      const target = json === undefined ? extractDocument : parseDocumentPackage(json).manifest;
      if (
        !acceptsServiceInput(
          target,
          provider ? parseDocumentPackage(provider).manifest : undefined,
        ) ||
        (translateTerms &&
          (target.provides.name !== extractDocument.provides.name ||
            target.provides.major !== extractDocument.provides.major))
      )
        return yield* Effect.fail("incompatible");
      for (const bytes of [provider, json]) {
        if (!bytes) continue;
        const { manifest } = parseDocumentPackage(bytes);
        yield* Effect.acquireRelease(
          Effect.try({
            try: () =>
              docs.install(
                {
                  ...manifest,
                  configure: () => ({}),
                  activate: () => (text: string) =>
                    executor
                      .execute({ operation: "run", json: bytes, text })
                      .pipe(
                        Effect.flatMap((reply) =>
                          reply._tag === "run"
                            ? Effect.succeed(reply.text)
                            : Effect.fail({ reason: "unexpected trial" }),
                        ),
                      ),
                },
                {},
              ),
            catch: unavailable,
          }),
          (handle) => Effect.promise(handle.stop),
        );
        yield* Effect.tryPromise({
          try: () => docs.select(manifest.provides, manifest.id),
          catch: unavailable,
        }).pipe(Effect.uninterruptible);
      }
      if (!json)
        yield* Effect.tryPromise({
          try: () => docs.select(target.provides, target.id),
          catch: unavailable,
        }).pipe(Effect.uninterruptible);
      if (translateTerms)
        yield* Effect.tryPromise({
          try: () => docs.select(translateDocument.provides, translateDocument.id),
          catch: unavailable,
        }).pipe(Effect.uninterruptible);
      return yield* docs.call(translateTerms ? translateDocument.provides : target.provides, {
        authorize,
        read: Effect.succeed(text),
      });
    });
    return yield* call.pipe(
      Effect.scoped,
      use.withPermitsIfAvailable(1),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    );
  });
  return EditorTranslation.of({ translate });
});
