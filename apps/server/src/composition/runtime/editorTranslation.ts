import {
  acceptsServiceInput,
  parseDocumentPackage,
} from "@exodus/observation-core/documentPackage";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  EditorTranslation,
  EditorTranslationBusyError,
} from "../../execution/context/editorDisclosure.ts";
import type { DocumentExecutor } from "../../observation/documentExtensions.ts";
import { makeDocumentServices, DocumentServiceError } from "./documentServices.ts";
import { extractDocument } from "./documentProviders/extract.ts";
import { translateDocument } from "./documentProviders/translate.ts";
import type { makeSourceExtensions } from "./sourceExtensions.ts";

const unavailable = (cause: unknown) =>
  new DocumentServiceError({ service: "document.translate", reason: "unavailable", cause });
const isDocumentServiceError = Schema.is(DocumentServiceError);
const isBusyError = (error: unknown): boolean =>
  isDocumentServiceError(error) && error.reason === "busy";

const DEFAULT_TRANSLATION_GLOSSARY = {
  Hello: "你好",
  error: "错误",
  missing: "缺失",
  invalid: "无效",
  file: "文件",
  expected: "预期",
  value: "值",
  required: "必填",
} as const;

export const makeEditorTranslation = Effect.fn("EditorTranslation.open")(function* (
  host: Effect.Success<ReturnType<typeof makeSourceExtensions>>,
  executor: DocumentExecutor["Service"],
) {
  // Each request builds an isolated scoped document pipeline so concurrent
  // translations never contend on a shared Cordis binding or drop requests.
  // Only a trusted adapter enters Cordis; package code stays data in the worker.
  function prepare(json?: string, provider?: string, translateTerms = true) {
    const target = json === undefined ? extractDocument : parseDocumentPackage(json).manifest;
    const upstream = provider ? parseDocumentPackage(provider).manifest : undefined;
    if (
      !acceptsServiceInput(target, upstream) ||
      (translateTerms &&
        (target.provides.name !== extractDocument.provides.name ||
          target.provides.major !== extractDocument.provides.major ||
          (upstream?.provides.name === translateDocument.provides.name &&
            upstream.provides.major === translateDocument.provides.major)))
    )
      return null;
    return Effect.fn("EditorTranslation.translate")(function* <E, R>(
      text: string,
      authorized: Effect.Effect<boolean, E, R>,
    ) {
      const authorize = () =>
        authorized.pipe(
          Effect.flatMap((ok) => (ok ? Effect.void : Effect.fail("denied" as const))),
        );
      const call = Effect.gen(function* () {
        yield* authorize();
        const requestHost = yield* host.fork().pipe(Effect.mapError(unavailable));
        const docs = makeDocumentServices(requestHost);
        if (translateTerms) {
          yield* Effect.try({
            try: () => docs.install(translateDocument, { glossary: DEFAULT_TRANSLATION_GLOSSARY }),
            catch: unavailable,
          });
        }
        if (!json) {
          yield* Effect.try({
            try: () => docs.install(extractDocument, { format: "markdown" }),
            catch: unavailable,
          });
        }
        for (const [bytes, manifest] of [
          [provider, upstream],
          [json, target],
        ] as const) {
          if (!bytes || !manifest) continue;
          yield* Effect.try({
            try: () =>
              docs.install(
                {
                  ...manifest,
                  configure: () => ({}),
                  activate: () => (input: string) =>
                    executor
                      .execute({ operation: "run", json: bytes, text: input })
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
          });
          yield* Effect.tryPromise({
            try: () => docs.select(manifest.provides, manifest.id),
            catch: unavailable,
          });
        }
        if (!json) {
          yield* Effect.tryPromise({
            try: () => docs.select(target.provides, target.id),
            catch: unavailable,
          });
        }
        if (translateTerms) {
          yield* Effect.tryPromise({
            try: () => docs.select(translateDocument.provides, translateDocument.id),
            catch: unavailable,
          });
        }
        return yield* docs.call(translateTerms ? translateDocument.provides : target.provides, {
          authorize,
          read: Effect.succeed(text),
        });
      });
      return yield* call.pipe(
        Effect.scoped,
        Effect.catchIf(
          (error) => !isBusyError(error),
          () => Effect.succeed(null),
        ),
        Effect.mapError(() => new EditorTranslationBusyError({ reason: "busy" })),
      );
    });
  }
  return EditorTranslation.of({ prepare });
});
