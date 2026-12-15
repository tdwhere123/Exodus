import { DOCUMENT_PROGRAM_LIMITS as limits } from "@exodus/observation-core/documentProgram";
import { expect, it } from "vite-plus/test";
import { runIsolatedText } from "../../../src/platform/process/isolatedText.ts";

it("passes a single string by value and drops all guest state between calls", async () => {
  const text = "é\u0000你好 🌱\n'quoted'";
  const transform = "(value) => { globalThis.previous = value; return value.toUpperCase() }";
  expect(await runIsolatedText(transform, text)).toBe(text.toUpperCase());
  expect(await runIsolatedText("() => typeof globalThis.previous", "")).toBe("undefined");
  expect(
    await runIsolatedText("function (s) { return JSON.parse(s).title }", '{"title":"Book"}'),
  ).toBe("Book");
});

it("exposes no ambient host API, I/O, built-in module access or timers", async () => {
  const source = `() => [
    typeof process, typeof require, typeof module, typeof Buffer, typeof fetch,
    typeof console, typeof WebSocket, typeof setTimeout, typeof performance, typeof Date
  ].join(",")`;
  expect(await runIsolatedText(source, "")).toBe(Array(10).fill("undefined").join(","));
});

it.each([
  "42",
  "() => 42",
  "() => ({ toString: () => 'coerced' })",
  "() => '\\ud800'",
  "(s) => { throw new Error(s) }",
  "() => 'x'.repeat(8 * 1024 * 1024)",
  "function recurse() { return 'x' + recurse() }",
])("rejects invalid guest results and failures without disclosing input for %s", async (source) => {
  const failure = runIsolatedText(source, "private-example");
  await expect(failure).rejects.toMatchObject({ reason: "invalid_program" });
  await expect(failure).rejects.not.toThrow("private-example");
});

it("bounds UTF-8 source, input and output separately", async () => {
  const text = "é".repeat(limits.inputBytes / 2);
  expect(await runIsolatedText("s => s", text)).toBe(text);
  await expect(runIsolatedText("s => s", text + "a")).rejects.toMatchObject({
    reason: "input_limit",
  });
  await expect(runIsolatedText("s => s", "\ud800")).rejects.toMatchObject({
    reason: "invalid_input",
  });
  await expect(runIsolatedText("é".repeat(limits.programBytes / 2 + 1), "")).rejects.toMatchObject({
    reason: "program_limit",
  });
  await expect(runIsolatedText("s => s + 'a'", text)).rejects.toMatchObject({
    reason: "output_limit",
  });
  await expect(runIsolatedText("s => s + s", "x".repeat(limits.outputBytes))).rejects.toMatchObject(
    { reason: "output_limit" },
  );
});

it("interrupts CPU-bound guest work and runs the next sample in a clean VM", async () => {
  const busy = "(s) => { for (let i = 0; i < 1_000_000_000; i++) {} return s }";
  await expect(runIsolatedText(busy, "before")).rejects.toMatchObject({ reason: "work_limit" });
  expect(await runIsolatedText("s => s", "after")).toBe("after");
});
