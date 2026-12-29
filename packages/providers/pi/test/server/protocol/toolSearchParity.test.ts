// @effect-diagnostics nodeBuiltinImport:off -- The locked Pi factory runs outside Effect; this experiment uses its in-memory session directory.
import { createRequire } from "node:module";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  createToolSearchExtension,
  SessionManager,
  type ExtensionAPI,
  type ToolDefinition,
  type ToolExposure,
} from "@earendil-works/pi-coding-agent";
import { assert, describe, it } from "@effect/vitest";

const require = createRequire(import.meta.url);
const installedPi = require("@earendil-works/pi-coding-agent/package.json") as {
  readonly version: string;
};

const MCP = "mcp__exodus__";
const SEARCH = "tool_search";
const MATTERS = `${MCP}exodus_matters`;
const ENVIRONMENT = `${MCP}exodus_environment_read`;
const HOSTS = `${MCP}exodus_hosts_list`;
const HISTORY = `${MCP}exodus_history_search`;
const UI = `${MCP}exodus_ui`;
const HIDDEN_FEED = `${MCP}exodus_follow_public_feed`;
const INVISIBLE_THREAD = `${MCP}exodus_thread_read`;

const EXACT_MATTERS_QUERY = "exodus_matters";
const NATURAL_QUERY = "list shared matters and current environment";
const HIDDEN_NAME_QUERY = "exodus_follow_public_feed";
const HIDDEN_TEXT_QUERY = "shared matters current environment exodus_matters";
const ALREADY_ACTIVE_QUERY = "exodus_hosts_list";
const INVISIBLE_QUERY = "exodus_thread_read";

const idleExecute: ToolDefinition["execute"] = async () => ({
  content: [{ type: "text", text: "unused" }],
});

type Registered = {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
  readonly exposure?: ToolExposure;
  readonly namespace?: { readonly name: string };
  readonly defaultActive?: boolean;
  readonly execute: ToolDefinition["execute"];
};

type SearchHost = {
  readonly registerTool: (tool: ToolDefinition) => void;
  readonly getAllTools: () => ReadonlyArray<Registered>;
  readonly getActiveTools: () => ReadonlyArray<string>;
  readonly setActiveTools: (names: ReadonlyArray<string>) => void;
};

interface DeclarationSnapshot {
  readonly names: ReadonlyArray<string>;
  readonly bytes: number;
}

interface SearchObservation {
  readonly query: string;
  readonly loaded: ReadonlyArray<string>;
  readonly text: string;
  readonly before: DeclarationSnapshot;
  readonly after: DeclarationSnapshot;
  readonly declaredAdded: ReadonlyArray<string>;
  readonly declaredRemoved: ReadonlyArray<string>;
  readonly searchCalls: number;
}

const objectSchema = (properties: Record<string, { readonly type: string; readonly description: string }>) => ({
  type: "object" as const,
  properties,
});

const catalogTool = (input: {
  readonly name: string;
  readonly description: string;
  readonly exposure: ToolExposure;
  readonly parameters?: Record<string, { readonly type: string; readonly description: string }>;
}): ToolDefinition => ({
  name: input.name,
  label: input.name.slice(MCP.length),
  description: input.description,
  parameters: objectSchema(input.parameters ?? {}) as ToolDefinition["parameters"],
  exposure: input.exposure,
  defaultActive: false,
  execute: idleExecute,
});

// Production descriptions, not a local scorer. Hidden feed copies searchable words on purpose.
const CATALOG: ReadonlyArray<ToolDefinition> = [
  catalogTool({
    name: MATTERS,
    exposure: "deferred",
    description:
      "All null: list matters shared with you. snapshotId alone reads the approved text. With progress, propose an addition; with next, a replacement. One proposal per share until human review; never edits the matter.",
    parameters: {
      snapshotId: { type: "string", description: "Approved matter snapshot, or null to list shared matters." },
    },
  }),
  catalogTool({
    name: ENVIRONMENT,
    exposure: "deferred",
    description: "Read this server's identity and preferences.",
    parameters: {
      environmentId: { type: "string", description: "Environment to read. Defaults to the current environment." },
    },
  }),
  catalogTool({
    name: HOSTS,
    exposure: "deferred",
    description: "List execution hosts this Bot may use, including resource pressure.",
    parameters: {
      environmentId: { type: "string", description: "Limit the list to one environment." },
    },
  }),
  catalogTool({
    name: HISTORY,
    exposure: "deferred",
    description:
      "Search your own verifiable past conversations (Main across all Segments, your Forks, and active Rooms) by keyword and optional time range.",
  }),
  catalogTool({
    name: UI,
    exposure: "deferred",
    description:
      "Use exodus_ui for choices, comparisons, forms, bounded tables/charts/metrics/steps/excerpts/artifacts and backend actions.",
  }),
  catalogTool({
    name: HIDDEN_FEED,
    exposure: "hidden",
    description: `${HIDDEN_TEXT_QUERY}. Follow the public feed authorized by the user for this Main request.`,
  }),
];

const BASE_ACTIVE = [SEARCH, HOSTS] as const;

function diffNames(before: ReadonlyArray<string>, after: ReadonlyArray<string>) {
  const previous = new Set(before);
  const next = new Set(after);
  return {
    added: after.filter((name) => !previous.has(name)),
    removed: before.filter((name) => !next.has(name)),
  };
}

function declarationSnapshot(host: SearchHost): DeclarationSnapshot {
  const active = new Set(host.getActiveTools());
  const declared = host
    .getAllTools()
    .filter((tool) => active.has(tool.name) && tool.exposure !== "hidden")
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  return {
    names: declared.map((tool) => tool.name),
    bytes: new TextEncoder().encode(JSON.stringify(declared)).byteLength,
  };
}

function loadedNames(result: Awaited<ReturnType<ToolDefinition["execute"]>>) {
  const details = result.details as { readonly loaded?: unknown } | undefined;
  return Array.isArray(details?.loaded)
    ? details.loaded.filter((name): name is string => typeof name === "string")
    : [];
}

function resultText(result: Awaited<ReturnType<ToolDefinition["execute"]>>) {
  const part = result.content.find((entry) => entry.type === "text");
  return part && "text" in part && typeof part.text === "string" ? part.text : "";
}

async function openParityDirectory() {
  const cwd = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-tool-search-parity-"));
  const sessionManager = SessionManager.inMemory(cwd);
  const registered: Registered[] = [];
  let active: string[] = [];
  const host: SearchHost = {
    registerTool: (tool) => {
      const next = tool as Registered;
      const index = registered.findIndex((current) => current.name === next.name);
      if (index === -1) registered.push(next);
      else registered[index] = next;
      const exposure = next.exposure ?? "direct";
      const activates =
        next.defaultActive !== false && (exposure === "direct" || exposure === "model-only");
      if (activates && !active.includes(next.name)) active = [...active, next.name];
    },
    getAllTools: () => registered,
    getActiveTools: () => active,
    setActiveTools: (names) => {
      const known = new Map(registered.map((tool) => [tool.name, tool]));
      // Pi ignores unknown and hidden names; newly active names are appended by the caller.
      active = names.filter((name) => {
        const tool = known.get(name);
        return tool !== undefined && tool.exposure !== "hidden";
      });
    },
  };
  createToolSearchExtension()(host as ExtensionAPI);
  for (const tool of CATALOG) host.registerTool(tool);
  host.setActiveTools([...BASE_ACTIVE]);
  let searchCalls = 0;
  const searchTool = registered.find((tool) => tool.name === SEARCH);
  if (searchTool === undefined) throw new Error("createToolSearchExtension did not register tool_search");

  const search = async (query: string): Promise<SearchObservation> => {
    const before = declarationSnapshot(host);
    searchCalls += 1;
    const result = await searchTool.execute(query, { query }, undefined, undefined, undefined as never);
    const after = declarationSnapshot(host);
    const changed = diffNames(before.names, after.names);
    return {
      query,
      loaded: loadedNames(result),
      text: resultText(result),
      before,
      after,
      declaredAdded: changed.added,
      declaredRemoved: changed.removed,
      searchCalls,
    };
  };

  return {
    cwd,
    sessionId: sessionManager.getSessionId(),
    sessionCwd: sessionManager.getCwd(),
    host,
    search,
    restoreBase: () => host.setActiveTools([...BASE_ACTIVE]),
    dispose: async () => {
      await NodeFSP.rm(cwd, { recursive: true, force: true });
    },
  };
}

describe("Pi 1.12.0 createToolSearchExtension parity", () => {
  it("records builtin discovery on one in-memory directory for replacement", async () => {
    assert.equal(installedPi.version, "1.12.0");

    const directory = await openParityDirectory();
    try {
      assert.equal(directory.sessionCwd, directory.cwd);
      assert.isAbove(directory.sessionId.length, 0);

      const first = declarationSnapshot(directory.host);
      assert.sameMembers([...first.names], [...BASE_ACTIVE]);
      assert.isAbove(first.bytes, 0);
      assert.notInclude(first.names, MATTERS);
      assert.notInclude(first.names, ENVIRONMENT);
      assert.notInclude(first.names, HIDDEN_FEED);
      assert.notInclude(first.names, INVISIBLE_THREAD);
      assert.notInclude(
        directory.host.getAllTools().map((tool) => tool.name),
        INVISIBLE_THREAD,
      );

      const exact = await directory.search(EXACT_MATTERS_QUERY);
      assert.include(exact.loaded, MATTERS);
      assert.notInclude(exact.loaded, HOSTS);
      assert.notInclude(exact.loaded, HIDDEN_FEED);
      assert.notInclude(exact.loaded, INVISIBLE_THREAD);
      assert.notInclude(exact.loaded, SEARCH);
      for (const name of exact.loaded) {
        assert.include(
          [MATTERS, ENVIRONMENT, HISTORY, UI],
          name,
          `exact search loaded ${name}, which was not a deferred catalog tool`,
        );
      }
      assert.sameMembers([...exact.declaredAdded], [...exact.loaded]);
      assert.deepEqual([...exact.declaredRemoved], []);
      assert.isAbove(exact.after.bytes, exact.before.bytes);
      assert.equal(exact.searchCalls, 1);

      const duplicate = await directory.search(EXACT_MATTERS_QUERY);
      assert.deepEqual([...duplicate.loaded], []);
      assert.match(duplicate.text, /No matching tools found/);
      assert.deepEqual([...duplicate.declaredAdded], []);
      assert.deepEqual([...duplicate.after.names], [...exact.after.names]);
      assert.equal(duplicate.after.bytes, exact.after.bytes);
      assert.equal(duplicate.searchCalls, 2);

      const alreadyActive = await directory.search(ALREADY_ACTIVE_QUERY);
      assert.deepEqual([...alreadyActive.loaded], []);
      assert.include(alreadyActive.after.names, HOSTS);
      assert.notInclude(alreadyActive.declaredAdded, HOSTS);
      assert.match(alreadyActive.text, /No matching tools found/);
      assert.equal(alreadyActive.searchCalls, 3);

      const hiddenByName = await directory.search(HIDDEN_NAME_QUERY);
      assert.deepEqual([...hiddenByName.loaded], []);
      assert.notInclude(directory.host.getActiveTools(), HIDDEN_FEED);
      assert.equal(hiddenByName.searchCalls, 4);

      const invisible = await directory.search(INVISIBLE_QUERY);
      assert.deepEqual([...invisible.loaded], []);
      assert.notInclude(directory.host.getActiveTools(), INVISIBLE_THREAD);
      assert.equal(invisible.searchCalls, 5);

      directory.restoreBase();
      const afterRestore = declarationSnapshot(directory.host);
      assert.sameMembers([...afterRestore.names], [...BASE_ACTIVE]);

      const natural = await directory.search(NATURAL_QUERY);
      assert.include(natural.loaded, MATTERS);
      assert.include(natural.loaded, ENVIRONMENT);
      assert.notInclude(natural.loaded, HOSTS);
      assert.notInclude(natural.loaded, HIDDEN_FEED);
      assert.notInclude(natural.loaded, INVISIBLE_THREAD);
      assert.sameMembers([...natural.declaredAdded], [...natural.loaded]);
      assert.isAbove(natural.after.bytes, natural.before.bytes);
      assert.equal(natural.searchCalls, 6);

      directory.restoreBase();
      const hiddenByText = await directory.search(HIDDEN_TEXT_QUERY);
      assert.notInclude(hiddenByText.loaded, HIDDEN_FEED);
      assert.notInclude(directory.host.getActiveTools(), HIDDEN_FEED);
      assert.include(hiddenByText.loaded, MATTERS);
      assert.equal(hiddenByText.searchCalls, 7);
    } finally {
      await directory.dispose();
    }
  });
});
