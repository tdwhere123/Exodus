import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import { foreignSubprocessEnvironment } from "@exodus/shared/testing/subprocessEnvironment";
import * as Effect from "effect/Effect";
import { runProbe } from "./maintenanceProbe.ts";

it.live("keeps host credentials out of package-manager probes", () =>
  Effect.gen(function* () {
    const node = yield* HostProcess.ExecutablePath;
    const keys = Object.keys(foreignSubprocessEnvironment);
    const source = `console.log(JSON.stringify({
      leaked: ${JSON.stringify(keys)}.filter((key) => process.env[key] !== undefined),
      kept: process.env.PROBE_FIXTURE_SETTING
    }))`;
    const output = yield* runProbe(node, ["-e", source], {
      ...foreignSubprocessEnvironment,
      PROBE_FIXTURE_SETTING: "configured",
    });
    expect(output).not.toBeNull();
    expect(JSON.parse(output!)).toEqual({ leaked: [], kept: "configured" });
  }).pipe(
    Effect.provideService(HostProcess.Environment, {
      ...process.env,
      ...foreignSubprocessEnvironment,
    }),
    Effect.provide(NodeServices.layer),
  ),
);
