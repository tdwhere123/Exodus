import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { EXODUS_PROJECT_FILE_NAME, type ExodusProjectFile } from "@exodus/contracts/workspace";
import { ExodusProjectFileFromJson } from "@exodus/shared/exodusProjectFile";

const decodeExodusProjectFileJson = Schema.decodeEffect(ExodusProjectFileFromJson);

export class ExodusProjectFileLoadError extends Schema.TaggedError<ExodusProjectFileLoadError>()(
  "ExodusProjectFileLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} ${EXODUS_PROJECT_FILE_NAME} at ${this.filePath}.`;
  }
}

export class ExodusProjectFileLoader extends Context.Service<
  ExodusProjectFileLoader,
  {
    /** Never fails; missing/unreadable/invalid files return none, with warnings for invalid files. */
    readonly load: (workspaceRoot: string) => Effect.Effect<Option.Option<ExodusProjectFile>>;
  }
>()("@exodus/server/workspace/project/store/ExodusProjectFileLoader") {}

const logExodusProjectFileLoadError = (error: ExodusProjectFileLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const load: ExodusProjectFileLoader["Service"]["load"] = Effect.fn(
    "ExodusProjectFileLoader.load",
  )(function* (workspaceRoot) {
    const filePath = path.join(workspaceRoot, EXODUS_PROJECT_FILE_NAME);
    const raw = yield* fileSystem.readFileString(filePath).pipe(
      Effect.asSome,
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed(Option.none<string>())
            : logExodusProjectFileLoadError(
                new ExodusProjectFileLoadError({
                  operation: "read",
                  workspaceRoot,
                  filePath,
                  cause: error,
                }),
              ).pipe(Effect.as(Option.none<string>())),
      }),
    );
    if (Option.isNone(raw)) {
      return Option.none<ExodusProjectFile>();
    }
    return yield* decodeExodusProjectFileJson(raw.value).pipe(
      Effect.asSome,
      Effect.catchTags({
        SchemaError: (error) =>
          logExodusProjectFileLoadError(
            new ExodusProjectFileLoadError({
              operation: "decode",
              workspaceRoot,
              filePath,
              cause: error,
            }),
          ).pipe(Effect.as(Option.none<ExodusProjectFile>())),
      }),
    );
  });

  return ExodusProjectFileLoader.of({ load });
});

export const layer = Layer.effect(ExodusProjectFileLoader, make);
