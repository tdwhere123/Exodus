import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

export const evalPiEnvironment = Effect.fn("evalPiEnvironment")(function* (scratch: string) {
  const path = yield* Path.Path;
  const host = yield* HostProcess.Environment;
  const home = path.join(scratch, "home");
  const agent = path.join(home, "pi");
  const isolated = {
    HOME: home,
    USERPROFILE: home,
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_STATE_HOME: path.join(home, "state"),
    PI_CODING_AGENT_DIR: agent,
    PI_CODING_AGENT_SESSION_DIR: path.join(agent, "sessions"),
  };
  return {
    ...Object.fromEntries(
      Object.entries(host).filter(([key]) => {
        const name = key.toUpperCase();
        return (
          name !== "CODEX_HOME" && name !== "CLAUDE_CONFIG_DIR" && !Object.hasOwn(isolated, name)
        );
      }),
    ),
    ...isolated,
  };
});
