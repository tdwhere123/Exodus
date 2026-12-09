// @effect-diagnostics nodeBuiltinImport:off -- inert protocol fixture on local pipes, with no remote service.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect, it } from "@effect/vitest";
import { printHtmlToPdf } from "../../../src/content/conversion/externalTools.ts";

// The fixture executable uses a POSIX shebang.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("sandboxed PDF process", () => {
  it.live("prints the prepared document via the same intercepted page and closes the browser", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-pdf-test-" });
      const bin = path.join(dir, "browser");
      const trace = path.join(dir, "trace");
      const expected = "%PDF-1.4\nfixture\n%%EOF";
      yield* fs.writeFileString(
        bin,
        `#!${process.execPath}
const fs = require("node:fs");
const record = s => fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(s)+"\\n");
record(process.argv.slice(2));
const reply = (msg) => fs.writeSync(4, JSON.stringify(msg)+"\\0");
const results = {
  "Target.createBrowserContext": {browserContextId:"context"},
  "Target.createTarget": {targetId:"page"},
  "Target.attachToTarget": {sessionId:"session"},
  "Runtime.evaluate": {result:{value:100}},
  "Page.printToPDF": {data:${JSON.stringify(Buffer.from(expected).toString("base64"))}},
};
let buffer="";
fs.createReadStream(null,{fd:3}).on("end",()=>process.exit()).on("data", chunk => {
  const messages=(buffer+chunk).split("\\0"); buffer=messages.pop();
  for(const raw of messages) {
    const {id,method,params,sessionId}=JSON.parse(raw);
    record(method);
    if(method==="Browser.close") process.exit(0);
    if(method==="Fetch.fulfillRequest") record({html:Buffer.from(params.body,"base64").toString(),headers:params.responseHeaders});
    reply({id,sessionId,result:results[method]??{}});
    if(method==="Page.navigate") reply({sessionId,method:"Fetch.requestPaused",params:{requestId:"main",frameId:"page",resourceType:"Document",request:{url:params.url}}});
    if(method==="Fetch.fulfillRequest") reply({sessionId,method:"Page.loadEventFired",params:{}});
  }
});
`,
        { mode: 0o700 },
      );
      const html =
        '<p>Test document</p><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">';
      const bytes = yield* printHtmlToPdf(bin, html);
      expect(bytes.toString()).toBe(expected);
      const events: unknown[] = (yield* fs.readFileString(trace))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(events[0]).not.toContain("--no-sandbox");
      expect(events).toContain("Fetch.enable");
      expect(events.indexOf("Fetch.enable")).toBeLessThan(events.indexOf("Page.navigate"));
      expect(events.indexOf("Fetch.fulfillRequest")).toBeLessThan(
        events.indexOf("Page.printToPDF"),
      );
      expect(events).toContain("Browser.close");
      expect(events).toContainEqual(
        expect.objectContaining({
          html: expect.stringContaining(html),
          headers: expect.arrayContaining([
            expect.objectContaining({ name: "Content-Security-Policy" }),
          ]),
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.live.each([
    {
      name: "profile socket refused by host",
      diagnostic:
        "FATAL:chrome/browser/process_singleton_posix.cc:297] Check failed: . socket() failed: Operation not permitted (1)",
      code: "UNSUPPORTED_IN_ENV",
    },
    {
      name: "host without a supported browser sandbox",
      diagnostic: "FATAL:zygote_host_impl_linux.cc:116] No usable sandbox!",
      code: "UNSUPPORTED_IN_ENV",
    },
    {
      name: "missing system browser library",
      diagnostic:
        "chrome: error while loading shared libraries: libExample.so: cannot open shared object file",
      code: "UNSUPPORTED_IN_ENV",
    },
    {
      name: "unexpected browser crash",
      diagnostic: "unexpected startup crash",
      code: "CONVERSION_FAILED",
    },
  ])("distinguishes $name without exposing raw stderr", ({ diagnostic, code }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-pdf-diagnostic-" });
      const bin = path.join(dir, "browser");
      yield* fs.writeFileString(
        bin,
        `#!${process.execPath}\nprocess.stderr.write(${JSON.stringify(diagnostic + "\nprivate-path-sentinel\n")}); process.exitCode = 1;\n`,
        { mode: 0o700 },
      );
      const error = yield* printHtmlToPdf(bin, "<p>test</p>").pipe(Effect.flip);
      expect(error.code).toBe(code);
      expect(error.tool).toBe("chrome");
      expect(error.detail).not.toContain("private-path-sentinel");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.live("returns a typed conversion failure without retrying browser startup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-pdf-fail-" });
      const bin = path.join(dir, "reject");
      const trace = path.join(dir, "trace");
      yield* fs.writeFileString(
        bin,
        `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(trace)},JSON.stringify(process.argv.slice(2))+"\\n");process.exit(1);`,
        { mode: 0o700 },
      );
      const err = yield* printHtmlToPdf(bin, "<p>test</p>").pipe(Effect.flip);
      expect(err).toMatchObject({ code: "CONVERSION_FAILED", tool: "chrome" });
      const runs = (yield* fs.readFileString(trace)).trim().split("\n");
      expect(runs).toHaveLength(1);
      expect(JSON.parse(runs[0]!)).not.toContain("--no-sandbox");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
