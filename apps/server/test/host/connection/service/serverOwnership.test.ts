import { assert, it } from "@effect/vitest";
import {
  OlderBootServiceError,
  ServerAlreadyRunningError,
} from "../../../../src/host/connection/service/serverOwnership.ts";

it("formats ownership error messages using Exodus naming and CLI commands", () => {
  const running = new ServerAlreadyRunningError({ stateDir: "/tmp/exodus-home/userdata" });
  assert.include(running.message, "An Exodus server already owns");
  assert.include(running.message, "Exodus home");
  assert.notInclude(running.message, "T3 Code");

  const older = new OlderBootServiceError({ baseDir: "/tmp/exodus-home" });
  assert.include(older.message, "An Exodus background service");
  assert.include(older.message, "`exodus update`");
  assert.include(older.message, "`exodus service restart`");
  assert.include(older.message, "`exodus service uninstall`");
  assert.include(older.message, "`exodus service install`");
  assert.include(older.message, "`npx @exodus/cli@latest`");
  assert.notInclude(older.message, "t3 update");
  assert.notInclude(older.message, "npx t3@latest");
});
