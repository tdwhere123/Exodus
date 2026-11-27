import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { IssueTrackerKind } from "@exodus/contracts/workspace";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  grantProject,
  insertBot,
  layer as authorization,
  projectA,
  projectB,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import * as IssueService from "../../../src/workspace/source-control/issue/IssueService.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import * as PullRequestService from "../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import { StepReferences } from "../../../src/workflow/step/runReferences.ts";
import { pullRequests } from "../../../src/workflow/observation/forgeApi.ts";
import { start } from "../../../src/workflow/step/stepServices.ts";
import { webhook, WebhookRequest } from "../../../src/workflow/definition/triggers.ts";
import { invoke, step, workflow } from "../../../src/workflow/definition/workflow.ts";
import { WorkflowAgents } from "../../../src/workflow/step/WorkflowAgents.ts";
import * as WorkflowEngine from "../../../src/workflow/run/WorkflowEngine.ts";
import * as WorkflowForge from "../../../src/workflow/observation/WorkflowForge.ts";
import type { ReferenceInput } from "../../../src/workflow/run/WorkflowStore.ts";
import { Workflows } from "../../../src/workflow/run/Workflows.ts";

const projectId = ProjectId.make("project-1");
const childResults = Schema.Struct({ invoked: Schema.String, detached: Schema.String });
const decodeChildResults = Schema.decodeUnknownEffect(childResults);
const forge = WorkflowForge.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(IssueService.IssueService)({ comment: () => Effect.void }),
      Layer.mock(PullRequestService.PullRequestService)({
        runAction: () => Effect.void as never,
        detail: () =>
          Effect.succeed({
            projectId,
            repository: "Me/App",
            number: 7,
            title: "Minutes wrap at the hour",
            url: "https://github.com/Me/App/pull/7",
            state: "merged",
          } as never),
      }),
      Layer.mock(ProjectService.ProjectService)({
        getByWorkspaceRoot: () => Effect.succeedSome({ id: projectId } as never),
        getById: () => Effect.succeedSome({ id: projectId, deletedAt: null } as never),
      }),
    ),
  ),
);

it.effect("rechecks live project and Bot authorization before every forge write", () =>
  Effect.gen(function* () {
    const writes: Array<string> = [];
    const called = (name: string) => Effect.sync(() => void writes.push(name));
    let archivedAt: string | null = null;
    let deletedAt: string | null = null;
    const deps = Layer.mergeAll(
      Layer.mock(ProjectService.ProjectService)({
        getById: (id) => Effect.sync(() => Option.some({ id, archivedAt, deletedAt } as never)),
      }),
      Layer.mock(IssueService.IssueService)({
        comment: () => called("issue.comment") as never,
        setState: () => called("issue.setState") as never,
        projectScope: () =>
          Effect.succeed({
            projectId: projectA,
            tracker: IssueTrackerKind.make("github"),
            host: "github.com",
            scope: "org/project",
          } as never),
        create: () =>
          called("issue.create").pipe(
            Effect.as({ key: "9", url: "https://example.test/9" } as never),
          ),
      }),
      Layer.mock(PullRequestService.PullRequestService)({
        comment: () => called("pr.comment") as never,
        runAction: () => called("pr.act") as never,
      }),
    );
    yield* insertBot(botId);
    assert.equal((yield* grantProject("grant-forge")).outcome.kind, "success");
    yield* Effect.gen(function* () {
      const forge = yield* WorkflowForge.WorkflowForge;
      const issue = {
        projectId: projectA,
        tracker: IssueTrackerKind.make("github"),
        host: "github.com",
        scope: "org/project",
        key: "9",
      };
      const pr = { projectId: projectA, host: "github.com", repository: "org/project", number: 1 };
      const operations = [
        forge.issues.comment(issue, "comment"),
        forge.issues.setState(issue, "closed"),
        forge.issues.create({ project: projectA, title: "issue" }),
        forge.pullRequests.comment(pr, "comment"),
        forge.pullRequests.act(pr, "merge"),
      ];
      const useScope = (allowedProjectIds: ReadonlyArray<ProjectId>) =>
        Effect.provideService(
          WorkflowForge.WorkflowForgeWriteScope,
          Effect.succeed({ responsibleBotId: botId, allowedProjectIds }),
        );
      yield* operations[0]!.pipe(useScope([projectA]));
      for (const operation of operations) {
        assert.match(
          (yield* operation.pipe(useScope([projectB]), Effect.flip)).reason,
          /outside.*scope/,
        );
      }
      archivedAt = "2026-11-26T00:00:00Z";
      assert.match(
        (yield* operations[1]!.pipe(useScope([projectA]), Effect.flip)).reason,
        /not active/,
      );
      archivedAt = null;
      deletedAt = "2026-11-26T00:00:01Z";
      assert.match(
        (yield* operations[2]!.pipe(useScope([projectA]), Effect.flip)).reason,
        /not active/,
      );
      deletedAt = null;
      assert.equal((yield* revokeProject("revoke-forge")).outcome.kind, "success");
      for (const operation of operations) {
        assert.match(
          (yield* operation.pipe(useScope([projectA]), Effect.flip)).reason,
          /no active grant/,
        );
      }
      assert.deepStrictEqual(writes, ["issue.comment"]);
    }).pipe(Effect.provide(WorkflowForge.layer.pipe(Layer.provide(deps))));
  }).pipe(Effect.provide(authorization)),
);

it.live("inherits webhook scope in invoked and detached runs and rechecks the assigned Bot", () =>
  Effect.gen(function* () {
    const writes: ProjectId[] = [];
    const projects = Layer.mock(ProjectService.ProjectService)({
      getById: (id) => Effect.succeedSome({ id, archivedAt: null, deletedAt: null } as never),
    });
    const host = Layer.mock(PullRequestService.PullRequestService)({
      comment: ({ projectId }) => Effect.sync(() => void writes.push(projectId)) as never,
    });
    const child = workflow(
      "write-comment",
      { version: 1, payload: Schema.Struct({ project: ProjectId }), returns: Schema.String },
      ({ project }) =>
        step(
          "comment",
          { returns: Schema.String },
          pullRequests
            .comment(
              {
                projectId: project,
                host: "github.com",
                repository: "org/project",
                number: 1,
              },
              "Workflow note",
            )
            .pipe(Effect.match({ onSuccess: () => "posted", onFailure: ({ reason }) => reason })),
        ),
    );
    const root = workflow(
      "comment-hook",
      {
        version: 1,
        payload: WebhookRequest,
        returns: childResults,
        triggers: [webhook("comment")],
        agent: { botId, projectId: projectA, target: { kind: "worker" } },
      },
      (request) =>
        Effect.gen(function* () {
          const project = ProjectId.make(request.body);
          const invoked = yield* invoke("invoke-comment", child, { project });
          const detached = yield* step(
            "start-comment",
            { returns: Schema.String },
            start(child, { project }, { key: request.headers["x-test-key"]! }).pipe(
              Effect.map(({ runId }) => runId),
            ),
          );
          return {
            invoked: invoked.outcome === "completed" ? invoked.value : invoked.reason,
            detached,
          };
        }),
    );
    yield* insertBot(botId);
    assert.equal((yield* grantProject("grant-hook-forge")).outcome.kind, "success");
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows;
      const sql = yield* SqlClient.SqlClient;
      const [hook] = yield* workflows.hooks;
      const [hookId, token] = hook!.path.split("/").slice(-2).map(decodeURIComponent);
      const completed = (run: { status: string }) => run.status === "completed";
      const deliver = Effect.fn("WorkflowForgeTest.deliver")(function* (
        key: string,
        project: ProjectId,
      ) {
        const run = Option.getOrThrow(
          yield* workflows.deliver({
            hookId: hookId!,
            token: token!,
            deliveryId: key,
            request: { method: "POST", headers: { "x-test-key": key }, query: "", body: project },
          }),
        );
        const { result } = yield* workflows.waitFor(run.runId, completed);
        const { invoked, detached } = yield* decodeChildResults(result);
        const detachedRun = yield* workflows.waitFor(detached, completed);
        assert.equal(detachedRun.parentRunId, run.runId);
        return [invoked, detachedRun.result];
      });
      for (const result of yield* deliver("outside", projectB)) {
        assert.match(String(result), /outside the workflow's authorized scope/);
      }
      assert.deepEqual(writes, []);
      assert.deepEqual(yield* deliver("allowed", projectA), ["posted", "posted"]);
      assert.deepEqual(writes, [projectA, projectA]);
      assert.equal((yield* revokeProject("revoke-hook-forge")).outcome.kind, "success");
      for (const result of yield* deliver("revoked", projectA)) {
        assert.match(String(result), /no active grant/);
      }
      yield* sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = ${botId}`;
      for (const result of yield* deliver("archived", projectA)) {
        assert.match(String(result), /no longer active/);
      }
      assert.deepEqual(writes, [projectA, projectA]);
      const cursors = yield* sql`
        SELECT coverage_mode AS mode, gap_reason AS reason
        FROM exodus_observation_cursors
      `;
      assert.deepEqual(cursors, [
        {
          mode: "history_gap",
          reason: "Webhook delivery does not establish continuous history",
        },
      ]);
    }).pipe(
      Effect.provide(
        WorkflowEngine.layer([root, child]).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              projects,
              Layer.mock(WorkflowAgents)({}),
              WorkflowForge.layer.pipe(
                Layer.provide(
                  Layer.mergeAll(projects, host, Layer.mock(IssueService.IssueService)({})),
                ),
              ),
              NodeCrypto.layer,
            ),
          ),
        ),
      ),
    );
  }).pipe(Effect.provide(authorization.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect("what a step does through the forge is kept against it, one key per thing", () =>
  Effect.gen(function* () {
    const { issues, pullRequests } = yield* WorkflowForge.WorkflowForge;
    const noted: Array<ReferenceInput> = [];
    const inStep = Context.make(StepReferences, {
      note: (reference) => Effect.sync(() => void noted.push(reference)),
    });
    const issue = {
      projectId,
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "me/app",
      key: "3",
    };
    yield* Effect.provideContext(
      Effect.all([
        // By its address, then as a listing names it: the same pull request either way.
        pullRequests.act(
          { project: "/home/me/app", url: "https://github.com/Me/App/pull/7" },
          "merge",
        ),
        pullRequests.read({ projectId, host: "github.com", repository: "me/app", number: 7 }),
        issues.comment(issue, "Looking at it."),
      ]),
      inStep,
    );
    // Outside a step nothing is kept.
    yield* issues.comment(issue, "Again.");
    assert.deepStrictEqual(
      noted.map(({ kind, key, title, state }) => ({ kind, key, title, state })),
      [
        { kind: "pullRequest", key: noted[1]!.key, title: "", state: undefined },
        {
          kind: "pullRequest",
          key: '["github.com","me/app",7]',
          title: "Minutes wrap at the hour",
          state: "merged",
        },
        { kind: "issue", key: '["github","github.com","me/app","3"]', title: "", state: undefined },
      ],
    );
    assert.deepStrictEqual(noted[1]!.address, {
      projectId,
      host: "github.com",
      repository: "me/app",
      number: 7,
    });
  }).pipe(Effect.provide(forge)),
);

it("a step's pull requests are the ones its thread was linked to while it ran", () => {
  const link = (number: number, linkedAt: string, source = "agent") => ({
    host: "github.com",
    repository: "me/app",
    number,
    url: `https://github.com/me/app/pull/${number}`,
    source,
    linkedAt,
    snapshot: null,
  });
  const references = WorkflowForge.linkedPullRequestReferences(
    {
      projectId,
      pullRequests: [
        link(1, "2026-01-01T00:00:00.000Z"),
        link(2, "2026-01-01T00:10:00.000Z"),
        link(3, "2026-01-01T00:10:00.000Z", "stack-dismissed"),
      ] as never,
    },
    Date.parse("2026-01-01T00:05:00.000Z"),
  );
  assert.deepStrictEqual(
    references.map((reference) => [reference.key, reference.url]),
    [['["github.com","me/app",2]', "https://github.com/me/app/pull/2"]],
  );
});
