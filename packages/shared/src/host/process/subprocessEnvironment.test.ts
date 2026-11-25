import { describe, expect, it } from "vite-plus/test";
import {
  foreignSubprocessEnvironment,
  modelSubprocessEnvironment,
} from "../../testing/subprocessEnvironment.ts";
import {
  scrubNonModelSubprocessEnvironment,
  scrubSubprocessEnvironment,
} from "./subprocessEnvironment.ts";

describe("subprocess environment filtering", () => {
  const shellEnvironment = {
    PATH: "/usr/bin",
    GIT_TERMINAL_PROMPT: "0",
    SSH_AUTH_SOCK: "/tmp/fixture-ssh.sock",
  };
  const environment = {
    ...foreignSubprocessEnvironment,
    ...modelSubprocessEnvironment,
    ...shellEnvironment,
  };

  it("keeps model credentials available to model-capable subprocesses", () => {
    expect(scrubSubprocessEnvironment(environment)).toEqual({
      ...modelSubprocessEnvironment,
      ...shellEnvironment,
    });
  });

  it("drops host and model credentials for non-model subprocesses", () => {
    expect(scrubNonModelSubprocessEnvironment(environment)).toEqual(shellEnvironment);
  });
});
