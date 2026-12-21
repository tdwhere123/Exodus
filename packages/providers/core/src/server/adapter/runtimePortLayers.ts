import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import {
  ExecutionPermitPort,
  ModelAuthPort,
  type ModelAuthDirectory,
} from "../AgentRuntimeProtocol.ts";

export const executionPermitPortDefaultLayer = Layer.succeed(ExecutionPermitPort, {
  fromSessionConfig: (config) =>
    config?.execution === undefined
      ? undefined
      : {
          runIdentity: {
            runId: config.execution.runId,
            bindingId: config.execution.bindingId,
            bindingGeneration: config.execution.bindingGeneration,
          },
          barrierEndpoint: config.execution.barrierEndpoint,
          barrierToken: config.execution.barrierToken,
          armContext: config.execution.armContext ?? (() => Effect.undefined),
          finishContext: config.execution.finishContext ?? (() => Effect.void),
          ...(config.execution.registerSteerContext
            ? { registerSteerContext: config.execution.registerSteerContext }
            : {}),
          ...(config.execution.finishSteerContext
            ? { finishSteerContext: config.execution.finishSteerContext }
            : {}),
        },
});

export const modelAuthPortDefaultLayer = Layer.effect(
  ModelAuthPort,
  Effect.sync(() => {
    const directories = new Map<string, ModelAuthDirectory & { references: number }>();
    return {
      acquireDirectory: (key: string) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            let directory = directories.get(key);
            if (!directory) {
              directory = { semaphore: Semaphore.makeUnsafe(1), changingCount: 0, references: 0 };
              directories.set(key, directory);
            }
            directory.references += 1;
            return directory;
          }),
          (directory) =>
            Effect.sync(() => {
              directory.references -= 1;
              // A credential write may still be unwinding when its controller scope closes.
              if (directory.references === 0 && directory.changingCount === 0)
                directories.delete(key);
            }),
        ),
    };
  }),
);
