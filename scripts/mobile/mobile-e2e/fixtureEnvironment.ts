// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - Host-side fixture creates an isolated local T3 environment.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";

import {
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  OrchestrationV2AppThreadJson,
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2RunJson,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2TurnItemJson,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { delay } from "./device.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const FIXTURE_PROJECT_ID = "t3code";
export const FIXTURE_PRIMARY_THREAD_ID = "remote-command-center";

const PI_INSTANCE = ProviderInstanceId.make("pi");
const PI_MODEL = { instanceId: PI_INSTANCE, model: "default" };
const MODEL_SELECTION = JSON.stringify({ instanceId: "pi", model: "default" });
const encodeThreadPayload = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2AppThreadJson));
const encodeRunPayload = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2RunJson));
const encodeMessagePayload = Schema.encodeSync(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);
const encodeRuntimeRequestPayload = Schema.encodeSync(
  Schema.fromJsonString(OrchestrationV2RuntimeRequestJson),
);
const encodeTurnItemPayload = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const PROJECT_SCRIPTS = JSON.stringify([
  {
    id: "dev",
    name: "Dev",
    command: "pnpm dev",
    icon: "play",
    runOnWorktreeCreate: false,
  },
  {
    id: "test",
    name: "Tests",
    command: "pnpm test",
    icon: "test",
    runOnWorktreeCreate: false,
  },
]);

const TERMINAL_PROMPT =
  "\u001b[1;32m→\u001b[0m \u001b[1;36mt3code\u001b[0m \u001b[1;34mgit:(\u001b[1;31mfeat/remote-command-center\u001b[1;34m)\u001b[0m \u001b[1;33m✗\u001b[0m ";

const TERMINAL_BUFFER = [
  `${TERMINAL_PROMPT}vpr dev`,
  "",
  "  \u001b[1;32mVITE\u001b[0m \u001b[32mv7.1.1\u001b[0m  \u001b[2mready in\u001b[0m \u001b[1m1.24s\u001b[0m",
  "",
  "  \u001b[32m→\u001b[0m  \u001b[2mLocal:\u001b[0m    \u001b[4;36mhttp://127.0.0.1:5173/\u001b[0m",
  "  \u001b[32m→\u001b[0m  \u001b[2mNetwork:\u001b[0m  \u001b[4;36mhttp://192.168.1.24:5173/\u001b[0m",
  "  \u001b[32m→\u001b[0m  \u001b[2mProject:\u001b[0m  \u001b[1mt3code\u001b[0m \u001b[2m(~/Code/t3code)\u001b[0m",
  "",
  "  \u001b[32m✓ 612 passed\u001b[0m   \u001b[33m△ 2 warnings\u001b[0m   \u001b[31m✗ 0 failed\u001b[0m",
  "",
  "  \u001b[42;30m READY \u001b[0m \u001b[2mwatching for changes, press\u001b[0m \u001b[1mq\u001b[0m \u001b[2mto quit\u001b[0m",
  "",
  TERMINAL_PROMPT,
].join("\r\n");

const BASE_ENVIRONMENT_PRESENCE = `export function environmentLabel(count: number): string {
  return \`${"${count}"} environments\`;
}
`;

const UPDATED_ENVIRONMENT_PRESENCE = `const PULSE = ["✦", "✧", "·", "✧"] as const;

export function environmentLabel(connected: number, total: number, frame: number): string {
  const pulse = PULSE[frame % PULSE.length];
  return \`${"${pulse} ${connected}/${total}"} ready\`;
}
`;

const REMOTE_HANDOFF_CARD = `import { View, Text } from "react-native";

export function RemoteHandoffCard(props: { machine: string; latencyMs: number }) {
  return (
    <View className="rounded-2xl bg-surface-2 p-4">
      <Text className="font-semibold">Ready on {props.machine}</Text>
      <Text className="text-success">Handoff in {props.latencyMs}ms</Text>
    </View>
  );
}
`;

const PROJECT_FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="10" fill="#000"/>
  <path d="M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509ZM86.7253 93.96C82.832 93.96 78.9653 93.4533 75.1253 92.44C71.2853 91.3733 68.032 89.88 65.3653 87.96L70.4053 78.04C72.5386 79.5867 75.0186 80.8133 77.8453 81.72C80.672 82.6267 83.5253 83.08 86.4053 83.08C89.6586 83.08 92.2186 82.44 94.0853 81.16C95.952 79.88 96.8853 78.12 96.8853 75.88C96.8853 73.7467 96.0586 72.0667 94.4053 70.84C92.752 69.6133 90.0853 69 86.4053 69H80.4853V60.44L96.0853 42.76L97.5253 47.4H68.1653V37H107.365V45.4L91.8453 63.08L85.2853 59.32H89.0453C95.9253 59.32 101.125 60.8667 104.645 63.96C108.165 67.0533 109.925 71.0267 109.925 75.88C109.925 79.0267 109.099 81.9867 107.445 84.76C105.792 87.48 103.259 89.6933 99.8453 91.4C96.432 93.1067 92.0586 93.96 86.7253 93.96Z" fill="#fff"/>
</svg>`;

export interface FixtureEnvironmentSpec {
  readonly id: string;
  readonly label: string;
  readonly projectId: string;
}

export interface FixtureThreadSpec {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly branch: string;
  readonly minutesAgo: number;
  readonly state?: "working" | "approval" | "plan";
  readonly settled?: boolean;
  readonly snoozeMinutes?: number;
  readonly request: string;
  readonly response: string | null;
}

export const FIXTURE_PROJECT = {
  id: FIXTURE_PROJECT_ID,
  title: "T3 Code",
  directory: "t3code",
  repositoryUrl: "https://github.com/pingdotgg/t3code.git",
  favicon: PROJECT_FAVICON,
} as const;

export const FIXTURE_ENVIRONMENT: FixtureEnvironmentSpec = {
  id: "moonbase-terminal",
  label: "Moonbase Terminal",
  projectId: FIXTURE_PROJECT_ID,
};

export const FIXTURE_THREADS: ReadonlyArray<FixtureThreadSpec> = [
  {
    id: FIXTURE_PRIMARY_THREAD_ID,
    projectId: FIXTURE_PROJECT_ID,
    title: "Make remote coding feel local ✦",
    branch: "feat/remote-command-center",
    minutesAgo: 3,
    request:
      "Give T3 Code a remote-first command center. Make three machines feel one tap away, keep agent work in sync, and make every handoff feel instant.",
    response:
      "T3 Code now treats every machine like it is right here in the room. ✦\n\n- Moonbase, Suspense Station, and Kernel Cabin stay live together\n- Terminal state follows you without losing a single line\n- Agent work remains perfectly in sync across devices\n- Handoffs land before your train of thought can wander\n\nI also ran the changed workspace: **612 tests passed**.",
  },
  {
    id: "pocket-command-center",
    projectId: FIXTURE_PROJECT_ID,
    title: "Put the command center in your pocket",
    branch: "feat/pocket-command-center",
    minutesAgo: 21,
    state: "approval",
    request: "Make switching between desktop, phone, and tablet feel like one continuous session.",
    response:
      "The handoff flow preserves the selected thread, terminal buffer, and working diff. The final motion treatment is ready for approval.",
  },
  {
    id: "handoff-haptics",
    projectId: FIXTURE_PROJECT_ID,
    title: "Tune the handoff haptics",
    branch: "feat/handoff-haptics",
    minutesAgo: 5 * 60,
    settled: true,
    request: "Give the desktop-to-phone handoff a haptic that lands with the animation.",
    response:
      "The handoff now taps once as the thread lands and stays silent on failure, so the phone never celebrates a handoff that did not happen.",
  },
];

function minutesBefore(now: number, minutes: number): string {
  return new Date(now - minutes * 60_000).toISOString();
}

async function runGit(workspaceRoot: string, args: ReadonlyArray<string>): Promise<void> {
  await execFile("git", [...args], {
    cwd: workspaceRoot,
    env: {
      ...NodeProcess.env,
      GIT_AUTHOR_NAME: "Alex Rivera",
      GIT_AUTHOR_EMAIL: "alex@lumen.test",
      GIT_COMMITTER_NAME: "Alex Rivera",
      GIT_COMMITTER_EMAIL: "alex@lumen.test",
    },
  });
}

async function seedFixtureWorkspace(workspaceRoot: string): Promise<void> {
  await NodeFSP.mkdir(NodePath.join(workspaceRoot, "apps/mobile/src/features/home"), {
    recursive: true,
  });
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "package.json"),
    `${JSON.stringify({ name: "t3code", private: true, scripts: { test: "vp test" } }, null, 2)}\n`,
  );
  await NodeFSP.writeFile(NodePath.join(workspaceRoot, "favicon.svg"), FIXTURE_PROJECT.favicon);
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "apps/mobile/src/features/home/environmentPresence.ts"),
    BASE_ENVIRONMENT_PRESENCE,
  );
  await runGit(workspaceRoot, ["init", "-b", "main"]);
  await runGit(workspaceRoot, ["remote", "add", "origin", FIXTURE_PROJECT.repositoryUrl]);
  await runGit(workspaceRoot, ["add", "."]);
  await runGit(workspaceRoot, ["commit", "-m", "Show connected environments"]);
  await runGit(workspaceRoot, ["checkout", "-b", "feat/remote-command-center"]);
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "apps/mobile/src/features/home/environmentPresence.ts"),
    UPDATED_ENVIRONMENT_PRESENCE,
  );
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "apps/mobile/src/features/home/RemoteHandoffCard.tsx"),
    REMOTE_HANDOFF_CARD,
  );
}

function utc(iso: string): DateTime.Utc {
  return DateTime.makeUnsafe(iso);
}

type FixtureTurnItem = OrchestrationV2TurnItemJson;

function turnItemBase(
  threadId: ThreadId,
  runId: RunId,
  nodeId: NodeId,
  id: string,
  ordinal: number,
  at: DateTime.Utc,
  status: FixtureTurnItem["status"],
) {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status,
    title: null,
    startedAt: at,
    completedAt: status === "completed" ? at : null,
    updatedAt: at,
  };
}

function insertThread(
  database: NodeSqlite.DatabaseSync,
  now: number,
  thread: FixtureThreadSpec,
  workspaceRoot: string,
): void {
  const threadId = ThreadId.make(thread.id);
  const projectId = ProjectId.make(thread.projectId);
  const runId = RunId.make(`${thread.id}-run`);
  const nodeId = NodeId.make(`${thread.id}-node`);
  const userMessageId = MessageId.make(`${thread.id}-request`);
  const assistantMessageId = MessageId.make(`${thread.id}-answer`);
  const createdAtIso = minutesBefore(now, thread.minutesAgo + 120);
  const updatedAtIso = minutesBefore(now, thread.minutesAgo);
  const requestAtIso = minutesBefore(now, thread.minutesAgo + 5);
  const createdAt = utc(createdAtIso);
  const updatedAt = utc(updatedAtIso);
  const requestAt = utc(requestAtIso);
  const snoozedUntilIso =
    thread.snoozeMinutes === undefined
      ? null
      : new Date(now + thread.snoozeMinutes * 60_000).toISOString();
  const snoozedAtIso =
    thread.snoozeMinutes === undefined
      ? null
      : minutesBefore(now, Math.max(1, Math.floor(thread.minutesAgo / 2)));
  const runStatus: OrchestrationV2Run["status"] =
    thread.state === "working" ? "running" : thread.state === "approval" ? "waiting" : "completed";
  const runCompletedAt = runStatus === "completed" ? updatedAt : null;
  const payload: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "mobile",
    id: threadId,
    projectId,
    title: thread.title,
    providerInstanceId: PI_INSTANCE,
    modelSelection: PI_MODEL,
    runtimeMode: "full-access",
    interactionMode: thread.state === "plan" ? "plan" : "default",
    branch: thread.branch,
    worktreePath: workspaceRoot,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt,
    updatedAt,
    archivedAt: null,
    settledOverride: thread.settled ? "settled" : null,
    settledAt: thread.settled ? updatedAt : null,
    lastVisitedAt: null,
    deletedAt: null,
    ...(snoozedUntilIso === null ? {} : { snoozedUntil: utc(snoozedUntilIso) }),
    ...(snoozedAtIso === null ? {} : { snoozedAt: utc(snoozedAtIso) }),
  };
  database
    .prepare(
      `INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, provider_instance_id,
        runtime_mode, interaction_mode, active_provider_thread_id,
        created_at, updated_at, archived_at, deleted_at, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
    )
    .run(
      thread.id,
      thread.projectId,
      thread.title,
      PI_INSTANCE,
      PI_INSTANCE,
      payload.runtimeMode,
      payload.interactionMode,
      null,
      createdAtIso,
      updatedAtIso,
      encodeThreadPayload(payload),
    );

  const run: OrchestrationV2Run = {
    id: runId,
    threadId,
    ordinal: 1,
    providerInstanceId: PI_INSTANCE,
    modelSelection: PI_MODEL,
    providerThreadId: null,
    userMessageId,
    rootNodeId: nodeId,
    activeAttemptId: null,
    status: runStatus,
    requestedAt: requestAt,
    startedAt: requestAt,
    completedAt: runCompletedAt,
    checkpointId: null,
    contextHandoffId: null,
  };
  database
    .prepare(
      `INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, provider_instance_id, provider_thread_id,
        status, requested_at, completed_at, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      run.id,
      thread.id,
      run.ordinal,
      PI_INSTANCE,
      PI_INSTANCE,
      null,
      runStatus,
      requestAtIso,
      runCompletedAt === null ? null : updatedAtIso,
      encodeRunPayload(run),
    );

  const insertMessage = (
    message: OrchestrationV2ConversationMessage,
    createdIso: string,
    updatedIso: string,
  ) => {
    database
      .prepare(
        `INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, run_id, node_id, role, streaming,
          created_at, updated_at, payload_json, search_text
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        message.id,
        thread.id,
        runId,
        nodeId,
        message.role,
        0,
        createdIso,
        updatedIso,
        encodeMessagePayload(message),
      );
  };
  insertMessage(
    {
      createdBy: "user",
      creationSource: "mobile",
      id: userMessageId,
      threadId,
      runId,
      nodeId,
      role: "user",
      text: thread.request,
      attachments: [],
      streaming: false,
      createdAt: requestAt,
      updatedAt: requestAt,
    },
    requestAtIso,
    requestAtIso,
  );
  if (thread.response !== null) {
    insertMessage(
      {
        createdBy: "agent",
        creationSource: "provider",
        id: assistantMessageId,
        threadId,
        runId,
        nodeId,
        role: "assistant",
        text: thread.response,
        attachments: [],
        streaming: false,
        createdAt: updatedAt,
        updatedAt: updatedAt,
      },
      updatedAtIso,
      updatedAtIso,
    );
  }

  const insertItem = (item: FixtureTurnItem) => {
    database
      .prepare(
        `INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
        ) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, 0)`,
      )
      .run(
        item.id,
        thread.id,
        runId,
        nodeId,
        item.ordinal,
        item.type,
        item.status,
        DateTime.formatIso(item.updatedAt),
        encodeTurnItemPayload(item),
      );
  };
  insertItem({
    ...turnItemBase(threadId, runId, nodeId, `${thread.id}-user-item`, 0, requestAt, "completed"),
    type: "user_message",
    createdBy: "user",
    creationSource: "mobile",
    messageId: userMessageId,
    inputIntent: "turn_start",
    text: thread.request,
    attachments: [],
  });
  if (thread.response !== null) {
    insertItem({
      ...turnItemBase(
        threadId,
        runId,
        nodeId,
        `${thread.id}-assistant-item`,
        1,
        updatedAt,
        "completed",
      ),
      type: "assistant_message",
      messageId: assistantMessageId,
      text: thread.response,
      streaming: false,
    });
  }
  if (thread.state === "approval") {
    const requestId = RuntimeRequestId.make(`${thread.id}-approval`);
    const runtimeRequest: OrchestrationV2RuntimeRequest = {
      id: requestId,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "command",
      status: "pending",
      responseCapability: {
        type: "live",
        providerSessionId: ProviderSessionId.make(`${thread.id}-session`),
      },
      createdAt: updatedAt,
      resolvedAt: null,
    };
    database
      .prepare(
        `INSERT INTO orchestration_v2_projection_runtime_requests (
          runtime_request_id, thread_id, node_id, provider_turn_id,
          kind, status, created_at, resolved_at, payload_json
        ) VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, ?)`,
      )
      .run(
        runtimeRequest.id,
        thread.id,
        nodeId,
        runtimeRequest.kind,
        runtimeRequest.status,
        updatedAtIso,
        encodeRuntimeRequestPayload(runtimeRequest),
      );
    insertItem({
      ...turnItemBase(
        threadId,
        runId,
        nodeId,
        `${thread.id}-approval-item`,
        2,
        updatedAt,
        "waiting",
      ),
      type: "approval_request",
      requestId,
      requestKind: "command",
    });
  }
  if (thread.state === "plan") {
    insertItem({
      ...turnItemBase(threadId, runId, nodeId, `${thread.id}-plan-item`, 2, updatedAt, "completed"),
      type: "proposed_plan",
      planId: PlanId.make(`${thread.id}-plan`),
      markdown: thread.response ?? thread.request,
      streaming: false,
    });
  }
}

const SEEDED_V2_TABLES = [
  "orchestration_v2_projection_runtime_requests",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_threads",
] as const;

const SEEDED_PROJECTION_TABLES = [...SEEDED_V2_TABLES, "projection_projects"] as const;
const SEEDED_TABLE_COLUMNS = {
  orchestration_v2_projection_threads: ["provider_instance_id"],
  orchestration_v2_projection_runs: ["provider_instance_id"],
  orchestration_v2_projection_messages: ["search_text"],
  orchestration_v2_projection_turn_items: ["inline_work_output"],
} as const;

export function hasSeedableSchema(dbPath: string): boolean {
  let database: NodeSqlite.DatabaseSync;
  try {
    database = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return false;
  }
  try {
    const tableCount = database
      .prepare(
        `SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN (${SEEDED_PROJECTION_TABLES.map(() => "?").join(", ")})`,
      )
      .get(...SEEDED_PROJECTION_TABLES) as { count: number };
    if (tableCount.count !== SEEDED_PROJECTION_TABLES.length) return false;

    for (const [table, columns] of Object.entries(SEEDED_TABLE_COLUMNS)) {
      const info = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      const names = new Set(info.map((column) => column.name));
      if (!columns.every((column) => names.has(column))) return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    database.close();
  }
}

async function waitForSeedableSchema(dbPath: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasSeedableSchema(dbPath)) return;
    await delay(250);
  }
  throw new Error(`The environment server did not migrate ${dbPath} within ${timeoutMs}ms.`);
}

function seedDatabase(dbPath: string, workspaceRoot: string, now: number): void {
  // The running server writes migrations/projections concurrently; wait for its lock instead of failing SQLITE_BUSY.
  const database = new NodeSqlite.DatabaseSync(dbPath, { timeout: 30_000 });
  try {
    database.exec("BEGIN IMMEDIATE");
    for (const table of SEEDED_V2_TABLES) {
      database.exec(`DELETE FROM ${table}`);
    }
    const latestThreadMinutes = Math.min(...FIXTURE_THREADS.map((thread) => thread.minutesAgo));
    database
      .prepare(
        `INSERT OR REPLACE INTO projection_projects (
          project_id, title, workspace_root, default_model_selection_json, scripts_json,
          created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        FIXTURE_PROJECT.id,
        FIXTURE_PROJECT.title,
        workspaceRoot,
        MODEL_SELECTION,
        PROJECT_SCRIPTS,
        minutesBefore(now, 60 * 24 * 90),
        minutesBefore(now, latestThreadMinutes),
      );

    for (const thread of FIXTURE_THREADS) {
      insertThread(database, now, thread, workspaceRoot);
    }

    database.exec("COMMIT");
  } catch (error) {
    // Failed BEGIN or automatic rollback leaves no transaction; preserve the original error if rollback fails.
    try {
      database.exec("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    database.close();
  }
}

/** Seeds the disposable fixture Git workspace, projection database, and terminal log. */
export async function seedFixtureEnvironment(input: {
  readonly baseDir: string;
  readonly now?: number;
}): Promise<{ readonly dbPath: string; readonly workspaceRoot: string }> {
  const now = input.now ?? Date.now();
  const workspaceRoot = NodePath.join(input.baseDir, "workspace", FIXTURE_PROJECT.directory);
  const dbPath = NodePath.join(input.baseDir, "userdata", "statev2.sqlite");

  await seedFixtureWorkspace(workspaceRoot);
  // Listening precedes migration completion; wait for the schema before reseeding.
  await waitForSeedableSchema(dbPath);
  seedDatabase(dbPath, workspaceRoot, now);

  const terminalDirectory = NodePath.join(input.baseDir, "userdata", "logs", "terminals");
  const safeThreadId = Buffer.from(FIXTURE_PRIMARY_THREAD_ID).toString("base64url");
  await NodeFSP.mkdir(terminalDirectory, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(terminalDirectory, `terminal_${safeThreadId}.log`),
    TERMINAL_BUFFER,
  );
  return { dbPath, workspaceRoot };
}
