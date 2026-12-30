// @effect-diagnostics globalFetchInEffect:off -- exercise real loopback status mapping.
import { expect, it } from "@effect/vitest";
import {
  MessageId,
  ProviderInstanceId,
  RunId,
  RequestId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { managedSkillDigest } from "@exodus/shared/exodusSkills";
import {
  EXECUTION_BOOTSTRAP_PATH,
  EXECUTION_CONTEXT_PATH,
} from "@exodus/provider-core/server/mcpSession";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  makeExecutionHttp,
  seedExecutionRun,
} from "../../../testkit/access/executionHttpTestkit.ts";
import { layer } from "../../../testkit/persona/personaRuntime.testkit.ts";
import {
  botId,
  grantProject,
  mainCaller,
  projectA,
  seedMainBot,
  threadId,
} from "../../../access/session/Authorization.testkit.ts";
import { SourceAuthorization } from "../../../../src/access/disclosure/SourceAuthorization.ts";
import {
  createSourceDisclosureInTx,
  revokeSourceDisclosureInTx,
} from "../../../../src/access/disclosure/sourceDisclosureStore.ts";
import {
  persistContextEvidence,
  readContextEvidence,
} from "../../../../src/execution/context/contextEvidence.ts";
import { createFormalSource } from "../../../../src/source/reader/sourceStore.ts";
import {
  EditorTranslation,
  EditorTranslationBusyError,
} from "../../../../src/execution/context/editorDisclosure.ts";
import {
  PhysicalResourceAdmission,
  type AdmissionSnapshot,
} from "../../../../src/host/admission/resourceAdmission.ts";
import { CurrentFileSource } from "../../../../src/workspace/files/observation/workspaceFilePreview.ts";
import { shellOperation } from "../../../../src/workspace/location/workLocationPolicy.ts";

it.live("denies a tool continuation when its Skill was revoked even after re-grant", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("permit-skill");
    const runId = RunId.make("run:permit-skill");
    const instanceId = ProviderInstanceId.make("pi");
    const sql = yield* SqlClient.SqlClient;
    const document = "---\nname: sample\ndescription: Example\n---\nSample.";
    const at = "2026-12-01T00:00:00.000Z";
    yield* sql`INSERT INTO exodus_managed_skills(skill_id,name,description,release,digest,document,enabled,version,updated_at)
    VALUES('managed:sample','sample','Example','1',${managedSkillDigest(document)},${document},1,1,${at})`;
    yield* sql`INSERT INTO exodus_bot_skill_configs(bot_id,skill_id,enabled,version,updated_at) VALUES(${botId},'managed:sample',1,1,${at})`;
    yield* seedExecutionRun({
      runId,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection: { instanceId, model: "local/fixture", effort: "off" },
      allowedSkillIds: ["managed:sample"],
    });
    const http = yield* makeExecutionHttp(Layer.empty);
    const { config } = yield* http.issue(runId, instanceId);
    const credential = config.execution!;
    const delivery = yield* credential.armContext!(
      "prefix",
      "12345678-1234-4234-8234-123456789abc",
    );
    const caller = (yield* http.registry.resolveBarrier!(credential.barrierToken))!.thread;
    yield* http.registry.acknowledgeExecutionContext!(caller, delivery!);
    const send = Effect.promise(() =>
      fetch(credential.barrierEndpoint, {
        method: "POST",
        headers: {
          authorization: "Bearer " + credential.barrierToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ phase: "send", assemblyIds: [] }),
      }),
    );
    expect((yield* send).status).toBe(204);
    yield* sql`UPDATE exodus_bot_skill_configs SET enabled=0,version=2 WHERE bot_id=${botId}`;
    expect((yield* send).status).toBe(403);
    yield* sql`UPDATE exodus_bot_skill_configs SET enabled=1,version=3 WHERE bot_id=${botId}`;
    expect((yield* send).status).toBe(403);
  }).pipe(Effect.provide(layer)),
);

it.live("distinguishes live authorization faults and evidence write faults from refusal", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("permit-fault");
    const runId = RunId.make("run:permit-fault");
    const instanceId = ProviderInstanceId.make("pi");
    yield* seedExecutionRun({
      runId,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection: { instanceId, model: "local/fixture", effort: "off" },
    });
    const auth = yield* SourceAuthorization;
    let failing = true;
    const http = yield* makeExecutionHttp(Layer.empty).pipe(
      Effect.provideService(SourceAuthorization, {
        ...auth,
        authorizeExecution: (caller) =>
          failing
            ? Effect.fail({ _tag: "internal_fault" } as const)
            : auth.authorizeExecution(caller),
      }),
    );
    const { config } = yield* http.issue(runId, instanceId);
    const credential = config.execution!;
    const post = (url: string | URL, body: object) =>
      Effect.promise(() =>
        fetch(url, {
          method: "POST",
          headers: {
            authorization: "Bearer " + credential.barrierToken,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );
    expect(
      (yield* post(new URL(EXECUTION_BOOTSTRAP_PATH, credential.barrierEndpoint), {
        phase: "authorize",
      })).status,
    ).toBe(500);
    failing = false;
    const send = { phase: "send", assemblyIds: [] };
    expect((yield* post(credential.barrierEndpoint, send)).status).toBe(403);
    const assembly = "12345678-1234-4234-8234-123456789abc";
    const delivery = yield* credential.armContext!("prefix", assembly);
    const caller = (yield* http.registry.resolveBarrier!(credential.barrierToken))!.thread;
    yield* http.registry.acknowledgeExecutionContext!(caller, delivery!);
    expect((yield* post(credential.barrierEndpoint, send)).status).toBe(204);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE exodus_context_evidence RENAME TO hidden_evidence`;
    expect((yield* post(credential.barrierEndpoint, send)).status).toBe(500);
  }).pipe(Effect.provide(layer)),
);

it.live(
  "denies the send permit when an explicitly disclosed source is revoked after context assembly",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("permit-revoked-disclosure");
      const sql = yield* SqlClient.SqlClient;
      const runId = RunId.make("run:permit-revoked-disclosure");
      const instanceId = ProviderInstanceId.make("pi");
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection: { instanceId, model: "local/fixture", effort: "off" },
      });
      const [snapshotRow] = yield* sql<{ readonly snapshotId: string }>`
        SELECT snapshot_id AS snapshotId FROM exodus_execution_snapshots WHERE run_id = ${runId}
      `;
      const snapshotId = ExecutionSnapshotId.make(snapshotRow!.snapshotId);
      const sourceId = SourceId.make("source:permit-user-private");
      const at = "2026-11-26T00:00:00.000Z";
      yield* createFormalSource({
        sourceId,
        revision: Revision.make(1),
        owner: { kind: "user_private" },
        locator: {
          kind: "thread_message",
          threadId,
          messageId: MessageId.make("message:permit-user-private"),
        },
        digest: "digest-permit-private",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: at,
      });
      const grantReq = RequestId.make("req-permit-disclose");
      const revokeReq = RequestId.make("req-permit-revoke");
      yield* sql`
        INSERT INTO exodus_command_receipts (
          request_id, receipt_id, command, request_digest, payload_hash, outcome_json, created_at
        ) VALUES
          (${grantReq}, 'rcpt-permit-1', 'disclosure.grant', 'd1', 'p1', '{"kind":"success","value":{}}', ${at}),
          (${revokeReq}, 'rcpt-permit-2', 'disclosure.revoke', 'd2', 'p2', '{"kind":"success","value":{}}', '2026-11-26T00:01:00.000Z')
      `;
      const { disclosure } = yield* createSourceDisclosureInTx({
        targetBotId: botId,
        sourceId,
        sourceRevision: Revision.make(1),
        commandRequestId: grantReq,
        now: at,
      });
      const http = yield* makeExecutionHttp(Layer.empty);
      const { config } = yield* http.issue(runId, instanceId);
      const credential = config.execution!;
      const assemblyId = "22345678-1234-4234-8234-123456789abc";
      const delivery = yield* credential.armContext!("prefix", assemblyId);
      const caller = (yield* http.registry.resolveBarrier!(credential.barrierToken))!.thread;
      yield* http.registry.acknowledgeExecutionContext!(caller, delivery!);
      yield* persistContextEvidence(runId, snapshotId, {
        assemblyId,
        status: "prepared",
        personaVersionRefs: {
          publicBaselineVersion: null,
          aboutMeVersion: null,
          selfAgreementVersion: null,
          selfHabitsVersion: null,
        },
        stableSectionStatus: [],
        selectedSources: [
          {
            sourceId,
            revision: Revision.make(1),
            category: "explicit_reference",
            charCount: 32,
          },
        ],
        excludedMaterials: [],
        budgetSummary: {
          totalBudget: 1000,
          reservedOutputBudget: 200,
          stableChars: 0,
          currentRequestChars: 10,
          dynamicChars: 32,
          remainingDynamicBudget: 758,
        },
      });
      yield* revokeSourceDisclosureInTx({
        disclosureId: disclosure.disclosureId,
        commandRequestId: revokeReq,
        now: "2026-11-26T00:01:00.000Z",
      });
      const response = yield* Effect.promise(() =>
        fetch(credential.barrierEndpoint, {
          method: "POST",
          headers: {
            authorization: "Bearer " + credential.barrierToken,
            "content-type": "application/json",
          },
          body: JSON.stringify({ phase: "send", assemblyIds: [assemblyId] }),
        }),
      );
      expect(response.status).toBe(403);
      const evidence = yield* readContextEvidence(runId);
      expect(evidence).toHaveLength(1);
      expect(evidence[0]?.status).toBe("prepared");
    }).pipe(Effect.provide(layer)),
);

it.live(
  "returns 500 on prepared source authorization internal fault while keeping refusal 403",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("permit-source-fault");
      const runId = RunId.make("run:permit-source-fault");
      const instanceId = ProviderInstanceId.make("pi");
      const sql = yield* SqlClient.SqlClient;
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection: { instanceId, model: "local/fixture", effort: "off" },
      });
      const [snapshotRow] = yield* sql<{ readonly snapshotId: string }>`
      SELECT snapshot_id AS snapshotId FROM exodus_execution_snapshots WHERE run_id = ${runId}
    `;
      const snapshotId = ExecutionSnapshotId.make(snapshotRow!.snapshotId);
      const sourceId = SourceId.make("source:permit-source-fault");
      const at = "2026-12-02T00:00:00.000Z";
      yield* createFormalSource({
        sourceId,
        revision: Revision.make(1),
        owner: { kind: "user_private" },
        locator: {
          kind: "thread_message",
          threadId,
          messageId: MessageId.make("message:permit-source-fault"),
        },
        digest: "digest-permit-source-fault",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: at,
      });
      const auth = yield* SourceAuthorization;
      let mode: "fault" | "deny" = "fault";
      const http = yield* makeExecutionHttp(Layer.empty).pipe(
        Effect.provideService(SourceAuthorization, {
          ...auth,
          authorizeSourceRead: (caller, source) =>
            mode === "fault"
              ? Effect.fail({ _tag: "internal_fault" } as const)
              : auth.authorizeSourceRead(caller, source),
        }),
      );
      const { config } = yield* http.issue(runId, instanceId);
      const credential = config.execution!;
      const assemblyId = "32345678-1234-4234-8234-123456789abc";
      const delivery = yield* credential.armContext!("prefix", assemblyId);
      const caller = (yield* http.registry.resolveBarrier!(credential.barrierToken))!.thread;
      yield* http.registry.acknowledgeExecutionContext!(caller, delivery!);
      yield* persistContextEvidence(runId, snapshotId, {
        assemblyId,
        status: "prepared",
        personaVersionRefs: {
          publicBaselineVersion: null,
          aboutMeVersion: null,
          selfAgreementVersion: null,
          selfHabitsVersion: null,
        },
        stableSectionStatus: [],
        selectedSources: [
          {
            sourceId,
            revision: Revision.make(1),
            category: "explicit_reference",
            charCount: 16,
          },
        ],
        excludedMaterials: [],
        budgetSummary: {
          totalBudget: 1000,
          reservedOutputBudget: 200,
          stableChars: 0,
          currentRequestChars: 10,
          dynamicChars: 16,
          remainingDynamicBudget: 774,
        },
      });
      const send = Effect.promise(() =>
        fetch(credential.barrierEndpoint, {
          method: "POST",
          headers: {
            authorization: "Bearer " + credential.barrierToken,
            "content-type": "application/json",
          },
          body: JSON.stringify({ phase: "send", assemblyIds: [assemblyId] }),
        }),
      );
      expect((yield* send).status).toBe(500);
      mode = "deny";
      expect((yield* send).status).toBe(403);
    }).pipe(Effect.provide(layer)),
);

it.live(
  "returns 500 when native tool work location check hits a SQL fault while keeping denial 403",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("permit-loc-fault");
      const runId = RunId.make("run:permit-loc-fault");
      const instanceId = ProviderInstanceId.make("pi");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_bot_project_grants SET access = 'work' WHERE bot_id = ${botId}`;
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection: { instanceId, model: "local/fixture", effort: "off" },
        allowedToolIds: ["read", "write"],
      });
      const http = yield* makeExecutionHttp(Layer.empty);
      const { config } = yield* http.issue(runId, instanceId);
      const credential = config.execution!;
      const delivery = yield* credential.armContext!(
        "prefix",
        "42345678-1234-4234-8234-123456789abc",
      );
      const caller = (yield* http.registry.resolveBarrier!(credential.barrierToken))!.thread;
      yield* http.registry.acknowledgeExecutionContext!(caller, delivery!);
      const sendResource = Effect.promise(() =>
        fetch(credential.barrierEndpoint, {
          method: "POST",
          headers: {
            authorization: "Bearer " + credential.barrierToken,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            phase: "resource",
            action: "filesystem",
            tool: "write",
          }),
        }),
      );
      // Lock work location without path -> real permission_denied -> 403
      yield* sql`
      UPDATE exodus_work_location_policies
      SET locked = 1, environment_id = 'local', canonical_cwd = '/workspace', version = version + 1
      WHERE conversation_id = ${mainCaller.conversationId}
    `;
      expect((yield* sendResource).status).toBe(403);

      // Corrupt work location table to force a real SqlError inside checkNativeToolWorkLocation -> 500
      yield* sql`DROP TABLE exodus_work_location_confirmations`;
      yield* sql`DROP TABLE exodus_work_location_policies`;
      expect((yield* sendResource).status).toBe(500);
    }).pipe(Effect.provide(layer)),
);

it.live("returns HTTP 503 busy when editor translation executor is saturated", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("permit-busy");
    const runId = RunId.make("run:permit-busy");
    const instanceId = ProviderInstanceId.make("pi");
    yield* seedExecutionRun({
      runId,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection: { instanceId, model: "local/fixture", effort: "off" },
      editorDisclosure: {
        botId,
        messageId: MessageId.make("msg:permit-busy"),
        grantRevision: Revision.make(1),
        target: {
          projectId: projectA,
          directory: "/workspace",
          relativePath: "README.md",
          revision: { digest: "0".repeat(64), mtimeNs: "1", byteSize: 12 },
          includeName: true,
          translateSelection: true,
          selection: { from: 0, to: 12 },
          diagnostics: false,
        },
      },
    });
    const http = yield* makeExecutionHttp(Layer.empty).pipe(
      Effect.provideService(CurrentFileSource, {
        read: () => Effect.succeed({ state: "unavailable" as const }),
        readDisclosure: () =>
          Effect.succeed({
            relativePath: "README.md",
            selection: "# Hello busy",
          }),
      }),
      Effect.provideService(EditorTranslation, {
        prepare: () => () => new EditorTranslationBusyError({ reason: "busy" }),
      }),
    );
    const { config } = yield* http.issue(runId, instanceId);
    const credential = config.execution!;
    yield* credential.armContext!("prefix", "12345678-1234-4234-8234-123456789abc");
    const response = yield* Effect.promise(() =>
      fetch(new URL(EXECUTION_CONTEXT_PATH, config.endpoint), {
        method: "POST",
        headers: {
          authorization: config.authorizationHeader,
        },
      }),
    );
    expect(response.status).toBe(503);
    expect(yield* Effect.promise(() => response.json())).toEqual({ reason: "busy" });
  }).pipe(Effect.provide(layer)),
);

it.live(
  "enforces exact bash/powershell tool identity across permits, project operations, and locked work locations",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      yield* fs.makeDirectory(path.join(cwd, "sub"));
      yield* seedMainBot();
      yield* grantProject("permit-shell-identity", { access: "work" });
      yield* sql`UPDATE exodus_execution_bindings SET cwd = ${cwd} WHERE binding_id = ${mainCaller.bindingId}`;
      const now = "2026-12-01T00:00:00.000Z";
      yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
        VALUES (${projectA}, 'permit-shell-identity', ${cwd}, '[]', ${now}, ${now})`;

      const admissionEpoch = uuidV4Unsafe();
      const snapshot = yield* SubscriptionRef.make<AdmissionSnapshot>({
        epoch: admissionEpoch,
        revision: 0,
        operations: [],
        notices: [],
        reservedBytes: 0,
        availableBytes: null,
        heavyAdmissionFreeSlots: null,
      });
      const stubAdmission = PhysicalResourceAdmission.of({
        snapshot,
        handle: (req) =>
          Effect.succeed({
            status: 200,
            reason: "ok",
            epoch: admissionEpoch,
            operationId: req.operationId,
            directory: req.cwd,
          }),
        reconcileStartup: () => Effect.succeed(false),
      });
      const http = yield* makeExecutionHttp(Layer.empty).pipe(
        Effect.provideService(PhysicalResourceAdmission, stubAdmission),
      );
      const instanceId = ProviderInstanceId.make("pi");

      const startRun = Effect.fn("PermitShellTest.startRun")(function* (
        id: string,
        ordinal: number,
        allowedToolIds: readonly string[],
      ) {
        const runId = RunId.make(id);
        yield* seedExecutionRun({
          runId,
          ordinal,
          cwd,
          allowedToolIds,
          modelSelection: { instanceId, model: "local/fixture", effort: "off" },
        });
        const { config } = yield* http.issue(runId, instanceId);
        const credential = config.execution!;
        const delivery = yield* credential.armContext!("prefix", uuidV4Unsafe());
        const caller = (yield* http.registry.resolveBarrier!(credential.barrierToken))!.thread;
        yield* http.registry.acknowledgeExecutionContext!(caller, delivery!);
        const post = (body: object) =>
          Effect.promise(() =>
            fetch(credential.barrierEndpoint, {
              method: "POST",
              headers: {
                authorization: "Bearer " + credential.barrierToken,
                "content-type": "application/json",
              },
              body: JSON.stringify({ phase: "resource", ...body }),
            }),
          );
        const finish = () => credential.finishContext!(delivery!);
        return { runId, post, finish };
      });

      // 1. Run authorized ONLY for powershell: missing/legacy shell defaults to bash and must not borrow powershell.
      const psOnly = yield* startRun("run:permit-powershell-only", 1, [
        "read",
        "write",
        "edit",
        "powershell",
      ]);
      expect(
        (yield* psOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
          shell: { tool: "powershell", toolCallId: "ps-1", command: "Get-Location" },
        })).status,
      ).toBe(200);
      expect(
        (yield* psOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
          shell: { tool: "bash", toolCallId: "b-1", command: "pwd" },
        })).status,
      ).toBe(403);
      expect(
        (yield* psOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
          shell: { toolCallId: "legacy-1", command: "pwd" },
        })).status,
      ).toBe(403);
      expect(
        (yield* psOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
        })).status,
      ).toBe(403);
      expect(
        (yield* psOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
          operation: { id: uuidV4Unsafe(), tool: "powershell", path: cwd },
        })).status,
      ).toBe(403);
      expect(
        (yield* psOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
          shell: { tool: "powershell", toolCallId: "ps-2", command: "Get-Location" },
          operation: { id: uuidV4Unsafe(), tool: "bash", path: cwd },
        })).status,
      ).toBe(403);
      expect(
        (yield* psOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
          shell: { tool: "powershell", toolCallId: "ps-3", command: "Get-Location" },
          operation: { id: uuidV4Unsafe(), tool: "powershell", path: cwd },
        })).status,
      ).toBe(200);
      expect(
        (yield* psOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
          shell: { tool: "pwsh", toolCallId: "ps-bad", command: "Get-Location" },
        })).status,
      ).toBe(403);
      expect(
        (yield* psOnly.post({
          action: "project",
          operation: { id: uuidV4Unsafe(), tool: "powershell", path: cwd },
        })).status,
      ).toBe(200);
      expect(
        (yield* psOnly.post({
          action: "project",
          operation: { id: uuidV4Unsafe(), tool: "bash", path: cwd },
        })).status,
      ).toBe(403);
      expect(
        (yield* psOnly.post({
          action: "project",
          operation: { id: uuidV4Unsafe(), tool: "powershell", path: path.join(cwd, "sub") },
        })).status,
      ).toBe(403);
      yield* psOnly.finish();

      // 2. Run authorized ONLY for bash: legacy omitted tool / omitted shell works for bash, never powershell.
      const bashOnly = yield* startRun("run:permit-bash-only", 2, [
        "read",
        "write",
        "edit",
        "bash",
      ]);
      expect(
        (yield* bashOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
          shell: { tool: "bash", toolCallId: "b-1", command: "pwd" },
        })).status,
      ).toBe(200);
      expect(
        (yield* bashOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
          shell: { toolCallId: "b-legacy", command: "pwd" },
        })).status,
      ).toBe(200);
      expect(
        (yield* bashOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
        })).status,
      ).toBe(200);
      expect(
        (yield* bashOnly.post({
          action: "reserve",
          operationId: uuidV4Unsafe(),
          cwd,
          shell: { tool: "powershell", toolCallId: "ps-1", command: "Get-Location" },
        })).status,
      ).toBe(403);
      expect(
        (yield* bashOnly.post({
          action: "project",
          operation: { id: uuidV4Unsafe(), tool: "powershell", path: cwd },
        })).status,
      ).toBe(403);
      yield* bashOnly.finish();

      // 3. Run authorized for both under a locked work location: confirmations cannot cross bash <-> powershell.
      yield* sql`
        UPDATE exodus_work_location_policies
        SET locked = 1, environment_id = 'local', canonical_cwd = ${cwd}, version = version + 1
        WHERE conversation_id = ${mainCaller.conversationId}
      `;
      const [policyRow] = yield* sql<{ readonly version: number }>`
        SELECT version FROM exodus_work_location_policies WHERE conversation_id = ${mainCaller.conversationId}
      `;
      const [bindingRow] = yield* sql<{ readonly version: number }>`
        SELECT version FROM exodus_execution_bindings WHERE binding_id = ${mainCaller.bindingId}
      `;
      const [grantRow] = yield* sql<{ readonly revision: number }>`
        SELECT revision FROM exodus_bot_project_grants WHERE bot_id = ${botId} AND project_id = ${projectA}
      `;
      const locked = yield* startRun("run:permit-both-locked", 3, [
        "read",
        "write",
        "edit",
        "bash",
        "powershell",
      ]);
      const psConfirm = shellOperation(locked.runId, "ps-locked", "Get-Date", "powershell");
      const bashConfirm = shellOperation(locked.runId, "bash-locked", "date", "bash");
      for (const [confirmationId, op] of [
        ["confirm-http-ps", psConfirm],
        ["confirm-http-bash", bashConfirm],
      ] as const) {
        yield* sql`
          INSERT INTO exodus_work_location_confirmations
            (confirmation_id, conversation_id, lock_version, binding_id, binding_version,
             grant_revision, environment_id, canonical_cwd, action, operation_id, operation, expires_at, approved_by)
          VALUES (${confirmationId}, ${mainCaller.conversationId}, ${policyRow!.version},
            ${mainCaller.bindingId}, ${bindingRow!.version}, ${grantRow!.revision},
            'local', ${cwd}, 'execute', ${op.operationId}, ${op.operation},
            strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'), 'operator')
        `;
      }
      const psOpId = uuidV4Unsafe();
      expect(
        (yield* locked.post({
          action: "reserve",
          operationId: psOpId,
          cwd,
          shell: { tool: "bash", toolCallId: "ps-locked", command: "Get-Date" },
        })).status,
      ).toBe(403);
      expect(
        (yield* locked.post({
          action: "reserve",
          operationId: psOpId,
          cwd,
          shell: { toolCallId: "ps-locked", command: "Get-Date" },
        })).status,
      ).toBe(403);
      expect(
        (yield* locked.post({
          action: "reserve",
          operationId: psOpId,
          cwd,
          shell: { tool: "powershell", toolCallId: "ps-locked", command: "Get-Date" },
        })).status,
      ).toBe(200);
      expect(
        (yield* locked.post({
          action: "launch",
          operationId: psOpId,
          epoch: admissionEpoch,
          cwd,
          shell: { tool: "powershell", toolCallId: "ps-locked", command: "Get-Date" },
        })).status,
      ).toBe(200);
      expect(
        (yield* locked.post({
          action: "confirm",
          operationId: psOpId,
          epoch: admissionEpoch,
          pid: 12345,
          cwd,
          shell: { tool: "powershell", toolCallId: "ps-locked", command: "Get-Date" },
        })).status,
      ).toBe(200);
      expect(
        (yield* locked.post({
          action: "renew",
          operationId: psOpId,
          epoch: admissionEpoch,
          cwd,
          shell: { tool: "powershell", toolCallId: "ps-locked", command: "Get-Date" },
        })).status,
      ).toBe(200);
      expect(
        (yield* locked.post({
          action: "renew",
          operationId: psOpId,
          epoch: admissionEpoch,
          cwd,
          shell: { tool: "bash", toolCallId: "ps-locked", command: "Get-Date" },
        })).status,
      ).toBe(403);

      const bashOpId = uuidV4Unsafe();
      expect(
        (yield* locked.post({
          action: "reserve",
          operationId: bashOpId,
          cwd,
          shell: { tool: "powershell", toolCallId: "bash-locked", command: "date" },
        })).status,
      ).toBe(403);
      expect(
        (yield* locked.post({
          action: "reserve",
          operationId: bashOpId,
          cwd,
          shell: { toolCallId: "bash-locked", command: "date" },
        })).status,
      ).toBe(200);
      yield* locked.finish();
    }).pipe(Effect.provide(layer)),
);
