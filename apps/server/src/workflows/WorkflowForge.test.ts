import { assert, it } from "@effect/vitest";
import { IssueTrackerKind, ProjectId } from "@exodus/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  botId,
  grantProject,
  insertBot,
  layer as authorization,
  projectA,
  projectB,
  revokeProject,
} from "../exodus/authorization/Authorization.testkit.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { StepReferences } from "./runReferences.ts";
import * as WorkflowForge from "./WorkflowForge.ts";
import type { ReferenceInput } from "./WorkflowStore.ts";

const projectId = ProjectId.make("project-1");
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
