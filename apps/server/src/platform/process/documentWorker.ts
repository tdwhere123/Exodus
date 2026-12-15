// @effect-diagnostics nodeBuiltinImport:off -- fixed Node worker entry and SEA availability check.
import * as NodeSea from "node:sea";
import * as NodeWorkerThreads from "node:worker_threads";
import {
  DOCUMENT_PACKAGE_BYTES,
  parseDocumentPackage,
  trialDocumentPackage,
} from "@exodus/observation-core/documentPackage";
import {
  DOCUMENT_PROGRAM_LIMITS,
  DocumentProgramError,
  runDocumentProgram,
} from "@exodus/observation-core/documentProgram";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { runIsolatedText } from "./isolatedText.ts";

type Request =
  | { readonly operation: "trial"; readonly json: string }
  | { readonly operation: "run"; readonly json: string; readonly text: string };

export class DocumentWorkerError extends Schema.TaggedError<
  DocumentWorkerError,
  { readonly brand: unique symbol }
>()("DocumentWorkerError", {
  reason: Schema.Literals([
    "invalid_package",
    "package_limit",
    "invalid_program",
    "invalid_input",
    "program_limit",
    "input_limit",
    "output_limit",
    "work_limit",
    "aborted",
    "unavailable",
    "worker_failed",
    "timeout",
  ]),
}) {}

async function execute(input: Request) {
  const { program, tests } = parseDocumentPackage(input.json);
  if ("javascript" in program) {
    const usage = { steps: 0, inputBytes: 0, outputBytes: 0, workUnits: 0 };
    const run = async (value: string) => {
      const text = await runIsolatedText(program.javascript, value).catch((error: unknown) => {
        if (isProgramError(error)) throw error;
        throw new DocumentWorkerError({ reason: "unavailable" });
      });
      usage.steps++;
      usage.inputBytes += Buffer.byteLength(value);
      usage.outputBytes += Buffer.byteLength(text);
      // Like the declarative program, account bytes separately from the VM CPU ceiling.
      usage.workUnits = usage.inputBytes + usage.outputBytes;
      return text;
    };
    if (input.operation === "run")
      return { _tag: "run" as const, text: await run(input.text), usage };
    const results = [];
    for (const sample of tests)
      results.push({ passed: (await run(sample.input)) === sample.expected });
    return {
      _tag: "trial" as const,
      passed: results.every((result) => result.passed),
      tests: results,
      usage,
    };
  }
  if (input.operation === "trial") {
    const result = trialDocumentPackage(input.json);
    const usage = { steps: 0, inputBytes: 0, outputBytes: 0, workUnits: 0 };
    for (const test of result.tests) {
      usage.steps += test.usage.steps;
      usage.inputBytes += test.usage.inputBytes;
      usage.outputBytes += test.usage.outputBytes;
      usage.workUnits += test.usage.workUnits;
    }
    return { _tag: "trial" as const, ...result, usage };
  }
  return { _tag: "run" as const, ...runDocumentProgram(JSON.stringify(program), input.text) };
}

export interface DocumentOperations {
  readonly execute: (
    input: Request,
  ) => Effect.Effect<Awaited<ReturnType<typeof execute>>, { readonly reason: string }>;
}

type Reply =
  | Awaited<ReturnType<typeof execute>>
  | { _tag: "failed"; reason: DocumentWorkerError["reason"] };
const entry = "exodus.document.v1";
const isProgramError = Schema.is(DocumentProgramError);
const isWorkerError = Schema.is(DocumentWorkerError);
const port = NodeWorkerThreads.parentPort;
if (port && NodeWorkerThreads.workerData === entry) {
  port.once("message", async (input: Request) => {
    try {
      port.postMessage(await execute(input));
    } catch (error) {
      const reason =
        isProgramError(error) || isWorkerError(error) ? error.reason : "invalid_package";
      port.postMessage({ _tag: "failed", reason } satisfies Reply);
    } finally {
      port.close();
    }
  });
}

const failed = () => new DocumentWorkerError({ reason: "worker_failed" });

function start(input: Request) {
  // Dynamic import by the host keeps this module an independent entry in the server bundle.
  const worker = new NodeWorkerThreads.Worker(new URL(import.meta.url), {
    name: entry,
    workerData: entry,
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
  });
  const reply = Promise.withResolvers<Reply>();
  const fail = () => reply.resolve({ _tag: "failed", reason: "worker_failed" });
  let message: Reply | undefined;
  worker.once("error", fail);
  worker.once("messageerror", fail);
  worker.once("message", (value: Reply) => {
    message = value;
  });
  worker.once("exit", (code) => {
    if (code === 0 && message) reply.resolve(message);
    else fail();
  });
  try {
    worker.postMessage(input, []);
  } catch {
    fail();
  }
  return { worker, reply: reply.promise };
}

const exceeds = (text: string, limit: number) =>
  text.length > limit || new TextEncoder().encode(text).byteLength > limit;

/** The Host owns admission and rechecks the live grant before disclosing the result. */
export const runDocumentWorker = Effect.fn("DocumentWorker.run")(function* (input: Request) {
  if (NodeSea.isSea()) return yield* new DocumentWorkerError({ reason: "unavailable" });
  const { json, operation } = input;
  if (typeof json !== "string" || (operation !== "trial" && operation !== "run"))
    return yield* new DocumentWorkerError({ reason: "invalid_package" });
  if (exceeds(json, DOCUMENT_PACKAGE_BYTES))
    return yield* new DocumentWorkerError({ reason: "package_limit" });
  // Copy only the declared strings. Trial never receives a live selection.
  let request: Request;
  if (operation === "trial") request = { operation, json };
  else {
    const text = input.text;
    if (typeof text !== "string")
      return yield* new DocumentWorkerError({ reason: "invalid_input" });
    if (exceeds(text, DOCUMENT_PROGRAM_LIMITS.inputBytes))
      return yield* new DocumentWorkerError({ reason: "input_limit" });
    request = { operation, json, text };
  }
  const result = yield* Effect.acquireUseRelease(
    Effect.try({ try: () => start(request), catch: failed }),
    ({ reply }) =>
      Effect.promise(() => reply).pipe(
        Effect.timeoutOrElse({
          duration: "5 seconds",
          orElse: () => Effect.fail(new DocumentWorkerError({ reason: "timeout" })),
        }),
      ),
    ({ worker }) =>
      worker.threadId === -1
        ? Effect.void
        : Effect.tryPromise({ try: () => worker.terminate(), catch: failed }).pipe(Effect.asVoid),
  );
  if (result._tag === "failed") return yield* new DocumentWorkerError({ reason: result.reason });
  return result;
});
