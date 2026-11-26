import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import {
  foreignSubprocessEnvironment,
  modelSubprocessEnvironment,
} from "@exodus/shared/testing/subprocessEnvironment";
import * as Effect from "effect/Effect";
import { runProbe } from "../../../src/server/maintenance/maintenanceProbe.ts";

it.live("keeps host and ambient model credentials out of package-manager probes", () =>
  Effect.gen(function* () {
    const node = yield* HostProcess.ExecutablePath;
    const keys = [
      ...Object.keys(foreignSubprocessEnvironment),
      ...Object.keys(modelSubprocessEnvironment),
    ];
    const source = `console.log(JSON.stringify({
      leaked: ${JSON.stringify(keys)}.filter((key) => process.env[key] !== undefined),
      kept: process.env.PROBE_FIXTURE_SETTING
    }))`;
    const output = yield* runProbe(node, ["-e", source], {
      ...foreignSubprocessEnvironment,
      ...modelSubprocessEnvironment,
      PROBE_FIXTURE_SETTING: "configured",
    });
    expect(output).not.toBeNull();
    expect(JSON.parse(output!)).toEqual({ leaked: [], kept: "configured" });
  }).pipe(
    Effect.provideService(HostProcess.Environment, {
      ...process.env,
      ...foreignSubprocessEnvironment,
      ...modelSubprocessEnvironment,
    }),
    Effect.provide(NodeServices.layer),
  ),
);
