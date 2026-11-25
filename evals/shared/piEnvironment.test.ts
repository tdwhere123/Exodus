import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import { modelSubprocessEnvironment } from "@exodus/shared/testing/subprocessEnvironment";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { evalPiEnvironment } from "./piEnvironment.ts";

it.effect(
  "isolates Pi state and host configuration while preserving explicit provider credentials",
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const scratch = yield* fs.makeTempDirectoryScoped();
      const home = path.join(scratch, "home");
      const environment = yield* evalPiEnvironment(scratch);
      assert.deepEqual(environment, {
        HOME: home,
        USERPROFILE: home,
        XDG_CACHE_HOME: path.join(home, "cache"),
        XDG_CONFIG_HOME: path.join(home, "config"),
        XDG_DATA_HOME: path.join(home, "data"),
        XDG_STATE_HOME: path.join(home, "state"),
        PI_CODING_AGENT_DIR: path.join(home, "pi"),
        PI_CODING_AGENT_SESSION_DIR: path.join(home, "pi", "sessions"),
        ...modelSubprocessEnvironment,
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.succeed(HostProcess.Environment, {
            HOME: "/ambient",
            UserProfile: "/ambient",
            XDG_CONFIG_HOME: "/ambient/config",
            CODEX_HOME: "/ambient/codex",
            CLAUDE_CONFIG_DIR: "/ambient/claude",
            PI_CODING_AGENT_DIR: "/ambient/pi",
            PI_CODING_AGENT_SESSION_DIR: "/ambient/sessions",
            ...modelSubprocessEnvironment,
          }),
        ),
      ),
    ),
);
