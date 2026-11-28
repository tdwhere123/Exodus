import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as HostProcess from "@exodus/shared/HostProcess";

import { makePiRpcConnection } from "../../../src/server/protocol/rpc.ts";

const leader = `
const { spawn } = require("node:child_process");
process.stdin.once("data", () => {
  const descendant = spawn(process.execPath, ["-e", "setTimeout(() => {}, 3000)"], {
    stdio: ["ignore", 1, "ignore"],
  });
  descendant.unref();
  process.stdout.write('{"type":"buffered"}\\n', () => process.exit(0));
});
`;

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "drains buffered frames and fails pending consumers when the exited leader's stdout stays open",
  () =>
    Effect.gen(function* () {
      const connection = yield* makePiRpcConnection({
        command: process.execPath,
        args: ["-e", leader],
        cwd: undefined,
        env: {},
      });
      const request = yield* connection.request({ type: "prompt" }).pipe(Effect.result, Effect.forkChild);
      expect(yield* Queue.take(connection.events)).toEqual({ type: "buffered" });
      expect(yield* connection.exited).toBe(0);

      const eventError = yield* Queue.take(connection.events).pipe(Effect.flip);
      expect(eventError).toMatchObject({
        _tag: "PiRpcError",
        operation: "read",
        detail: "pi process exited with code 0",
      });
      const requestResult = yield* Fiber.join(request);
      expect(Result.isFailure(requestResult) ? requestResult.failure : undefined).toBe(eventError);
    }).pipe(Effect.timeout("2 seconds"), Effect.scoped, Effect.provide(NodeServices.layer)),
);
