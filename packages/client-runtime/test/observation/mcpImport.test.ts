import { ProjectId } from "@exodus/contracts/protocol/identity";
import { ExternalMcpChange } from "@exodus/contracts/protocol/mcp";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { previewMcpImport } from "../../src/observation/index.ts";

const project = { id: ProjectId.make("isolated"), workspaceRoot: "/tmp/project" };
const local = {
  command: "codegraph",
  args: ["serve", "--mcp", "--no-watch", "--no-telemetry", "--path", project.workspaceRoot],
  cwd: project.workspaceRoot,
};
const remote = { url: "https://example.invalid/mcp" };
const pasted = (mcpServers: unknown) => JSON.stringify({ mcpServers });
const decode = Schema.decodeUnknownSync(ExternalMcpChange);

it("previews only new configurations and hands no command, path or grants to the host", () => {
  const result = previewMcpImport(pasted({ local, remote }), project);
  if (result.kind !== "preview") throw new Error("Missing preview");
  expect(
    result.entries.map((entry) => {
      if (entry.kind !== "ready") throw new Error("Unexpected refusal");
      const payload = { ...entry.draft, requestId: "human-confirmation" };
      expect(decode(payload)).toEqual(payload);
      return entry.draft;
    }),
  ).toEqual([
    {
      serverId: "local",
      expectedVersion: 0,
      change: { kind: "configureCodeGraph", name: "local", projectId: project.id },
    },
    {
      serverId: "remote",
      expectedVersion: 0,
      change: { kind: "configure", name: "remote", endpoint: remote.url, credential: null },
    },
  ]);
});

it("requires an exact project match and rejects unmanaged execution and credential fields without echoing them", () => {
  expect(previewMcpImport(pasted({ local }))).toMatchObject({
    entries: [{ reason: "project_required" }],
  });
  const result = previewMcpImport(
    pasted({
      wrong: { ...local, cwd: "/other" },
      flags: { ...local, args: [...local.args, "--extra"] },
      path: { ...local, args: [...local.args.slice(0, -1), "/other"] },
      shell: { ...local, command: "/other/codegraph" },
      env: { ...local, env: { TOKEN: "private-fixture" } },
      headers: { ...remote, headers: { Authorization: "private-fixture" } },
      credentials: { url: "https://private-fixture@example.invalid" },
      query: { url: remote.url + "?token=private-fixture" },
      variable: { url: "https://${HOST}/mcp" },
      disabled: { ...remote, enabled: false },
      unknown: { ...remote, execution: "ignored" },
    }),
    project,
  );
  if (result.kind !== "preview") throw new Error("Missing preview");
  expect(result.entries).toHaveLength(11);
  expect(result.entries.every((entry) => entry.kind === "blocked" && !("draft" in entry))).toBe(
    true,
  );
  expect(JSON.stringify(result)).not.toContain("private-fixture");
});

it("uses the host server identity constraint for import candidates", () => {
  expect(previewMcpImport(pasted({ "a.b": remote, "-invalid": remote }))).toMatchObject({
    entries: [{ kind: "ready" }, { kind: "blocked" }],
  });
});

it("distinguishes empty, ambiguous, malformed and oversized imports", () => {
  expect(previewMcpImport(pasted({}))).toEqual({ kind: "preview", entries: [] });
  for (const input of [
    "{",
    "{}",
    '{"mcpServers":{"x":{},"x":{}}}',
    pasted([]),
    "x".repeat(65537),
  ]) {
    expect(previewMcpImport(input).kind).toBe("invalid");
  }
});
