// @effect-diagnostics nodeBuiltinImport:off -- Load the interpreter and its WASM from the same on-disk package in the worker.
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import {
  DOCUMENT_PROGRAM_LIMITS as limits,
  DocumentProgramError,
} from "@exodus/observation-core/documentProgram";
import * as Schema from "effect/Schema";

const requireInterpreter = NodeModule.createRequire(import.meta.url);
const isProgramError = Schema.is(DocumentProgramError);

const utf8 = new TextEncoder();
const exceeds = (value: string, max: number) =>
  value.length > max || utf8.encode(value).byteLength > max;

/** One fresh guest per sample or call. The enclosing worker owns hard termination. */
export async function runIsolatedText(source: string, text: string): Promise<string> {
  if (typeof source !== "string" || !source.isWellFormed())
    throw new DocumentProgramError({ reason: "invalid_program" });
  if (exceeds(source, limits.programBytes))
    throw new DocumentProgramError({ reason: "program_limit" });
  if (typeof text !== "string" || !text.isWellFormed())
    throw new DocumentProgramError({ reason: "invalid_input" });
  if (exceeds(text, limits.inputBytes)) throw new DocumentProgramError({ reason: "input_limit" });

  const { Intrinsics, QuickJS } = requireInterpreter(
    "quickjs-wasi",
  ) as typeof import("quickjs-wasi");
  const wasm = await NodeFSP.readFile(requireInterpreter.resolve("quickjs-wasi/quickjs.wasm"));
  let interrupted = false;
  let polls = 0;
  let deadline = Infinity;
  using vm = await QuickJS.create({
    wasm,
    memoryLimit: 4 * 1024 * 1024,
    maxStackSize: 256 * 1024,
    intrinsics: Intrinsics.EVAL | Intrinsics.JSON | Intrinsics.MAP_SET,
    timezoneOffset: 0,
    // No host callbacks, module loader or native extensions. Even the guest's
    // initial random seed and internal logging are independent of the host.
    wasi: (memory: { readonly buffer: ArrayBuffer }) => ({
      clock_time_get(_clock: number, _precision: bigint, ptr: number) {
        new DataView(memory.buffer).setBigUint64(ptr, 1_000_000n, true);
        return 0;
      },
      random_get(ptr: number, size: number) {
        new Uint8Array(memory.buffer, ptr, size).fill(1);
        return 0;
      },
      fd_write: () => 8,
    }),
    interruptHandler: () => {
      interrupted ||= ++polls > limits.workUnits || performance.now() >= deadline;
      return interrupted;
    },
  });

  deadline = performance.now() + 100;
  try {
    using transform = vm.evalCode('"use strict"; (\n' + source + "\n)");
    if (!transform.isFunction) throw new DocumentProgramError({ reason: "invalid_program" });
    using input = vm.newString(text);
    using result = vm.callFunction(transform, vm.undefined, input);
    if (interrupted) throw new DocumentProgramError({ reason: "work_limit" });
    // Never coerce objects or run a guest-supplied toString method.
    if (!result.isString) throw new DocumentProgramError({ reason: "invalid_program" });
    using length = result.getProp("length");
    if (length.toNumber() > limits.outputBytes)
      throw new DocumentProgramError({ reason: "output_limit" });
    const output = result.toString();
    if (!output.isWellFormed()) throw new DocumentProgramError({ reason: "invalid_program" });
    if (exceeds(output, limits.outputBytes))
      throw new DocumentProgramError({ reason: "output_limit" });
    return output;
  } catch (error) {
    if (isProgramError(error)) throw error;
    // Guest exception text can contain the selection. Never forward it.
    throw new DocumentProgramError({ reason: interrupted ? "work_limit" : "invalid_program" });
  }
}
