import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAdministrativeClientScopes,
  type ExecutionCallerContext,
} from "@exodus/contracts/access";
import { BindingId, EnvironmentId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { currentDesktopBootstrapToken } from "@exodus/shared/desktopBootstrapToken";
import * as HostProcess from "@exodus/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as EnvironmentAuth from "../../../src/access/session/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerEnvironment from "../../../src/platform/identity/ServerEnvironmentTag.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import {
  managePersonalReadFolders,
  authorizePersonalReadTarget,
  listPersonalReadRoots,
} from "../../../src/conversation/segment/personal-read/personalReadFolders.ts";
import { mayReplayPersonalReadBindingInTx } from "../../../src/access/personal-read/personalReadHistory.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import {
  seedMainBot,
  seedOtherBot,
  mainCaller,
  otherCaller,
  insertBinding,
  projectA,
} from "../../access/session/Authorization.testkit.ts";

const envId = EnvironmentId.make("personal-fixture-host");
const desktopSecret = "synthetic-personal-desktop-secret";
const epoch = Date.parse("2026-12-14T02:00:00.000Z");
const desktop = { mode: "desktop", host: "127.0.0.1" } as const;
const configLayer = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.map(ServerConfig.ServerConfig, (config) => ({
    ...config,
    ...desktop,
    desktopBootstrapSecret: desktopSecret,
  })),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "personal-read-test-" })));
const host = (environmentId: EnvironmentId) => ({
  getEnvironmentId: Effect.succeed(environmentId),
  getDescriptor: Effect.die("Descriptor not needed by scope fixture"),
});
const runtime = Layer.mergeAll(EnvironmentAuth.layer, admissionLayer).pipe(
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provideMerge(configLayer),
  Layer.provideMerge(Layer.succeed(ServerEnvironment.ServerEnvironment, host(envId))),
);
const req = (pathname: string, headers?: Record<string, string>) =>
  HttpServerRequest.fromWeb(
    new Request("http://127.0.0.1:13773" + pathname, headers ? { headers } : {}),
  );
const viaRpcTicket = Effect.fn("PersonalReadFixture.ticket")(function* (token: string) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(
    req("/api/auth/session", { authorization: `Bearer ${token}` }),
  );
  const ticket = yield* auth.issueWebSocketTicket(session, { use: "rpc" });
  return yield* auth.authenticateWebSocketUpgrade(
    req("/ws?" + new URLSearchParams({ wsTicket: Redacted.value(ticket.ticket) })),
    "rpc",
  );
});
const desktopOwner = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const token = yield* currentDesktopBootstrapToken(
    desktopSecret,
    (yield* DateTime.now).epochMilliseconds,
  ).pipe(Effect.provide(NodeCrypto.layerMac));
  const issued = yield* auth.exchangeBootstrapCredentialForAccessToken(token, undefined, {
    deviceType: "desktop",
    label: "Fixture desktop",
  });
  return yield* viaRpcTicket(issued.access_token);
});
const makeRun = Effect.fn("PersonalReadFixture.run")(function* (
  base: ExecutionCallerContext,
  suffix: string,
  generation: number,
) {
  const caller = {
    ...base,
    projectId: null,
    bindingId: BindingId.make("personal-binding-" + suffix),
    threadId: ThreadId.make("personal-thread-" + suffix),
    generation,
  };
  const runId = RunId.make("personal-run-" + suffix);
  const messageId = "personal-user-" + suffix;
  const sql = yield* SqlClient.SqlClient;
  yield* insertBinding(caller);
  const moved =
    yield* sql`UPDATE exodus_current_bindings SET binding_id=${caller.bindingId},version=${generation},updated_at='2026-12-14T02:00:00.000Z'
    WHERE conversation_id=${caller.conversationId} AND binding_kind='bot_main' RETURNING binding_id`;
  if (!moved.length)
    yield* sql`INSERT INTO exodus_current_bindings(binding_id,conversation_id,bot_id,binding_kind,version,updated_at)
    VALUES(${caller.bindingId},${caller.conversationId},${caller.botId},'bot_main',${generation},'2026-12-14T02:00:00.000Z')`;
  yield* sql`INSERT INTO exodus_runs(run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
    VALUES(${runId},${caller.threadId},1,'pi','fixture','running','2026-12-14T02:00:00.000Z',json_object('userMessageId',${messageId}))`;
  yield* sql`INSERT INTO exodus_messages(message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json,search_text)
    VALUES(${messageId},${caller.threadId},${runId},'user',0,'2026-12-14T02:00:00.000Z','2026-12-14T02:00:00.000Z',json_object('createdBy','user','creationSource','web','text','fixture'),'fixture')`;
  return { caller, runId };
});

const seedPaths = Effect.fn("PersonalReadFixture.paths")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(home, "ordinary"),
    replaced = path.join(home, "replace"),
    overlap = path.join(home, "project"),
    protectedDir = path.join(home, ".ssh");
  for (const dir of [root, replaced, overlap, protectedDir])
    yield* fs.makeDirectory(dir, { recursive: true });
  const file = path.join(root, "report.txt"),
    hidden = path.join(root, ".env");
  yield* fs.writeFileString(file, "fixture report");
  yield* fs.writeFileString(hidden, "synthetic hidden");
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES(${projectA},'Registered',${overlap},'[]','2026','2026')`;
  return { root, replaced, overlap, protectedDir, file, hidden };
});
const refuse = Effect.fn("PersonalReadFixture.refuse")(function* <A, E, R>(
  op: Effect.Effect<A, E, R>,
) {
  expect(Result.isFailure(yield* Effect.result(op))).toBe(true);
});
it.layer(Layer.merge(NodeServices.layer, NodeCrypto.layer))(
  "personal read owner and immutable permit",
  (it) => {
    it.effect(
      "requires real desktop owner, binds folder and revokes old operation/history after regrant",
      () =>
        Effect.gen(function* () {
          yield* TestClock.setTime(epoch);
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
          const outside = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
          yield* Effect.gen(function* () {
            yield* seedMainBot();
            yield* seedOtherBot();
            const sql = yield* SqlClient.SqlClient;
            const { root, replaced, overlap, protectedDir, file, hidden } = yield* seedPaths(home);
            const owner = yield* desktopOwner;
            const auth = yield* EnvironmentAuth.EnvironmentAuth;
            const pair = yield* auth.createPairingLink({ scopes: AuthAdministrativeClientScopes });
            const paired = yield* auth.exchangeBootstrapCredentialForAccessToken(
              pair.credential,
              undefined,
              { deviceType: "desktop" },
            );
            const pairedSession = yield* viaRpcTicket(paired.access_token);
            expect(
              yield* managePersonalReadFolders(pairedSession, {
                action: "list",
                botId: mainCaller.botId,
              }),
            ).toEqual({ kind: "rejected", reason: "permission_denied" });
            const prep = yield* managePersonalReadFolders(owner, {
              action: "prepare",
              botId: mainCaller.botId,
              paths: [
                { path: root },
                { path: replaced },
                { path: overlap },
                { path: protectedDir },
                { path: outside },
                { path: file },
              ],
            });
            if (prep.kind !== "prepared") return yield* Effect.die("Expected prepared");
            expect(prep.candidates.map((c) => c.path).sort()).toEqual([root, replaced].sort());
            expect(prep.rejected).toHaveLength(4);
            const old = prep.candidates.find((c) => c.path === replaced)!;
            yield* fs.rename(replaced, path.join(home, "retired"));
            yield* fs.makeDirectory(replaced);
            expect(
              yield* managePersonalReadFolders(owner, {
                action: "confirm",
                botId: mainCaller.botId,
                expectedStateDigest: prep.stateDigest,
                selected: [{ path: old.path, candidateDigest: old.candidateDigest }],
              }),
            ).toEqual({ kind: "rejected", reason: "invalid_selection" });
            const selected = prep.candidates.find((c) => c.path === root)!;
            const confirm = () =>
              managePersonalReadFolders(owner, {
                action: "confirm",
                botId: mainCaller.botId,
                expectedStateDigest: prep.stateDigest,
                selected: [{ path: selected.path, candidateDigest: selected.candidateDigest }],
              });
            const granted = yield* confirm();
            if (granted.kind !== "state") return yield* Effect.die("Expected grant");
            expect(granted.folders).toHaveLength(1);
            expect(granted.folders[0]).toMatchObject({ path: root, status: "active", revision: 1 });
            expect(yield* confirm()).toEqual({ kind: "rejected", reason: "conflict" });
            expect(
              yield* managePersonalReadFolders(owner, { action: "list", botId: otherCaller.botId }),
            ).toMatchObject({ kind: "state", folders: [] });
            const live = yield* makeRun(mainCaller, "first", 2);
            const foreign = yield* makeRun(otherCaller, "foreign", 2);
            const op = { id: "00000000-0000-4000-8000-000000000001", tool: "read", path: file };
            const verify = (
              preview: boolean,
              extra: Partial<Parameters<typeof authorizePersonalReadTarget>[2]> = {},
            ) => authorizePersonalReadTarget(live.caller, live.runId, { ...op, ...extra }, preview);
            yield* refuse(authorizePersonalReadTarget(foreign.caller, foreign.runId, op, true));
            yield* refuse(verify(true, { path: hidden }));
            yield* refuse(verify(true, { tool: "write" }));
            yield* refuse(verify(true, { tool: "grep" }));
            yield* refuse(verify(false));
            yield* refuse(
              verify(true).pipe(
                Effect.provideService(
                  ServerEnvironment.ServerEnvironment,
                  host(EnvironmentId.make("other-host")),
                ),
              ),
            );
            const missingIdentity = verify(true);
            yield* refuse(
              missingIdentity.pipe(
                Effect.updateContext<
                  Effect.Services<typeof missingIdentity>,
                  Effect.Services<typeof missingIdentity>
                >(Context.omit(ServerEnvironment.ServerEnvironment)),
              ),
            );
            const preview = yield* verify(true);
            expect(preview.root).toBe(root);
            expect(yield* sql`SELECT 1 FROM exodus_binding_personal_read_dependencies`).toEqual([]);
            expect(yield* listPersonalReadRoots(live.caller, live.runId)).toMatchObject([
              { path: root, access: "read" },
            ]);
            expect(
              yield* sql`SELECT 1 FROM exodus_binding_personal_read_dependencies`,
            ).toHaveLength(1);
            yield* refuse(
              verify(false, {
                id: "00000000-0000-4000-8000-000000000002",
                personalReadScope: preview.personalReadScope,
              }),
            );
            yield* verify(false, { personalReadScope: preview.personalReadScope });
            expect(
              yield* sql`SELECT scope_revision AS revision FROM exodus_binding_personal_read_dependencies WHERE binding_id=${live.caller.bindingId}`,
            ).toEqual([{ revision: 1 }]);
            expect(
              yield* mayReplayPersonalReadBindingInTx(live.caller, live.caller.bindingId),
            ).toBe(true);
            expect(
              yield* mayReplayPersonalReadBindingInTx(live.caller, live.caller.bindingId).pipe(
                Effect.provideService(
                  ServerEnvironment.ServerEnvironment,
                  host(EnvironmentId.make("restored-host")),
                ),
              ),
            ).toBe(false);
            expect(
              yield* mayReplayPersonalReadBindingInTx(foreign.caller, live.caller.bindingId),
            ).toBe(false);
            const revoked = yield* managePersonalReadFolders(owner, {
              action: "revoke",
              botId: mainCaller.botId,
              scopeId: granted.folders[0]!.scopeId,
              expectedStateDigest: granted.stateDigest,
            });
            if (revoked.kind !== "state") return yield* Effect.die("Expected revoked");
            expect(revoked.folders[0]).toMatchObject({ status: "revoked", revision: 2 });
            expect(
              yield* sql`SELECT status FROM exodus_execution_bindings WHERE binding_id=${live.caller.bindingId}`,
            ).toEqual([{ status: "invalidated" }]);
            expect(
              yield* mayReplayPersonalReadBindingInTx(live.caller, live.caller.bindingId),
            ).toBe(false);
            yield* refuse(verify(false, { personalReadScope: preview.personalReadScope }));
            const again = yield* managePersonalReadFolders(owner, {
              action: "prepare",
              botId: mainCaller.botId,
              paths: [{ path: root }],
            });
            if (again.kind !== "prepared") return yield* Effect.die("Expected prepare again");
            const grantedAgain = yield* managePersonalReadFolders(owner, {
              action: "confirm",
              botId: mainCaller.botId,
              expectedStateDigest: again.stateDigest,
              selected: again.candidates.map((c) => ({
                path: c.path,
                candidateDigest: c.candidateDigest,
              })),
            });
            expect(grantedAgain).toMatchObject({
              kind: "state",
              folders: [{ status: "active", revision: 3 }],
            });
            const next = yield* makeRun(mainCaller, "second", 3);
            yield* refuse(
              authorizePersonalReadTarget(
                next.caller,
                next.runId,
                { ...op, personalReadScope: preview.personalReadScope },
                false,
              ),
            );
            expect(
              yield* mayReplayPersonalReadBindingInTx(next.caller, live.caller.bindingId),
            ).toBe(false);
            const fresh = yield* authorizePersonalReadTarget(next.caller, next.runId, op, true);
            expect(fresh.personalReadScope.revision).toBe(3);
            yield* authorizePersonalReadTarget(
              next.caller,
              next.runId,
              { ...op, personalReadScope: fresh.personalReadScope },
              false,
            );
            yield* sql`UPDATE exodus_projects SET workspace_root=${root} WHERE project_id=${projectA}`;
            expect(yield* listPersonalReadRoots(next.caller, next.runId)).toEqual([]);
            yield* refuse(
              authorizePersonalReadTarget(
                next.caller,
                next.runId,
                { ...op, personalReadScope: fresh.personalReadScope },
                false,
              ),
            );
          }).pipe(Effect.provide(runtime), Effect.provideService(HostProcess.HomeDirectory, home));
        }),
    );
  },
);
