/**
 * Work item mutation operations (`create`, `comment`, `update`, `setState`, `setReaction`) for
 * `AzureDevOpsIssueTracker`.
 */
import * as Effect from "effect/Effect";
import type * as Result from "effect/Result";
import type {
  IssueTrackerApi,
  IssueTrackerError,
} from "@exodus/source-control-core/server/IssueTracker";

import * as AzureDevOpsCli from "../cli/AzureDevOpsCli.ts";
import {
  azureDevOpsReactionType,
  closedStateNames,
  decodeWorkItemJson,
  witInvokeArgs,
  workItemStates,
  type AzureDevOpsWorkItem,
  type ClosedStates,
} from "./azureDevOpsIssueJson.ts";

/** Which work item type a new issue is filed as, in order of preference across the stock processes. */
const CREATE_TYPES = ["Issue", "Bug", "Task", "User Story", "Product Backlog Item"];

export interface AzureDevOpsIssueMutationDeps {
  readonly run: (input: {
    readonly cwd: string;
    readonly operation: string;
    readonly args: ReadonlyArray<string>;
    readonly stdin?: string | undefined;
  }) => Effect.Effect<string, IssueTrackerError>;
  readonly read: <A>(input: {
    readonly cwd: string;
    readonly operation: string;
    readonly args: ReadonlyArray<string>;
    readonly stdin?: string | undefined;
    readonly decode: (raw: string) => Result.Result<A, unknown>;
  }) => Effect.Effect<A, IssueTrackerError>;
  readonly invokeWithBody: (input: {
    readonly cwd: string;
    readonly operation: string;
    readonly args: ReadonlyArray<string>;
    readonly body: unknown;
  }) => Effect.Effect<string, IssueTrackerError>;
  readonly scoped: (
    operation: string,
    input: { readonly host: string; readonly scope: string },
  ) => Effect.Effect<
    { readonly organization: string; readonly project: string },
    IssueTrackerError
  >;
  readonly target: (
    operation: string,
    input: { readonly host: string; readonly scope: string; readonly key: string },
  ) => Effect.Effect<
    { readonly organization: string; readonly project: string; readonly number: number },
    IssueTrackerError
  >;
  readonly workItem: (input: {
    readonly cwd: string;
    readonly operation: string;
    readonly organization: string;
    readonly project: string;
    readonly number: number;
    readonly closed: ClosedStates;
  }) => Effect.Effect<AzureDevOpsWorkItem, IssueTrackerError>;
  readonly workItemTypes: (input: {
    readonly cwd: string;
    readonly operation: string;
    readonly organization: string;
    readonly project: string;
  }) => Effect.Effect<
    ReadonlyArray<{
      readonly name: string;
      readonly isDisabled?: boolean | undefined;
      readonly states?:
        | ReadonlyArray<{ readonly name: string; readonly category: string }>
        | undefined;
    }>,
    IssueTrackerError
  >;
  readonly refused: (operation: string, detail: string, cause?: unknown) => IssueTrackerError;
  readonly unreadable: (operation: string, cause: unknown) => IssueTrackerError;
}

function updateWorkItem(
  deps: AzureDevOpsIssueMutationDeps,
  input: {
    readonly cwd: string;
    readonly operation: string;
    readonly organization: string;
    readonly number: number;
    readonly args: ReadonlyArray<string>;
    readonly stdin?: string | undefined;
  },
) {
  return deps
    .run({
      cwd: input.cwd,
      operation: input.operation,
      args: [
        "boards",
        "work-item",
        "update",
        "--detect",
        "false",
        "--organization",
        input.organization,
        "--id",
        String(input.number),
        ...input.args,
      ],
      stdin: input.stdin,
    })
    .pipe(Effect.asVoid);
}

/** Azure keeps tags as one `; `-joined field and takes exactly one assignee. */
function fieldArgs(
  deps: AzureDevOpsIssueMutationDeps,
  operation: string,
  input: {
    readonly labels?: ReadonlyArray<string> | undefined;
    readonly assignees?: ReadonlyArray<string> | undefined;
  },
): Effect.Effect<ReadonlyArray<string>, IssueTrackerError> {
  if ((input.assignees?.length ?? 0) > 1) {
    return Effect.fail(
      deps.refused(operation, "An Azure DevOps work item has one assignee at most."),
    );
  }
  const fields = [
    ...(input.labels === undefined ? [] : [["System.Tags", input.labels.join("; ")] as const]),
    ...(input.assignees === undefined
      ? []
      : [["System.AssignedTo", input.assignees[0] ?? ""] as const]),
  ];
  // `az` reads `field=@path` as that local file, and a field value has no stdin to go through.
  if (fields.some(([, value]) => value.startsWith("@"))) {
    return Effect.fail(
      deps.refused(operation, "Azure DevOps takes no label or assignee that starts with `@`."),
    );
  }
  return Effect.succeed(fields.map(([name, value]) => `${name}=${value}`));
}

const createIssueHandler =
  (deps: AzureDevOpsIssueMutationDeps): NonNullable<IssueTrackerApi["create"]> =>
  (input) => {
    const title = AzureDevOpsCli.textOption("--title", input.title);
    const body =
      input.body.length === 0 ? undefined : AzureDevOpsCli.textOption("--description", input.body);
    // az has one stdin, so a second value read from it goes in a call of its own.
    const bodyFollows = title.stdin !== undefined && body?.stdin !== undefined;
    return deps.scoped("create", input).pipe(
      Effect.flatMap((scope) =>
        deps.workItemTypes({ ...scope, cwd: input.cwd, operation: "create" }).pipe(
          Effect.flatMap((types) => {
            const names = types.flatMap((type) => (type.isDisabled ? [] : [type.name]));
            const type = CREATE_TYPES.find((name) => names.includes(name)) ?? names[0];
            return type === undefined
              ? Effect.fail(deps.refused("create", "The project offers no work item type to file."))
              : fieldArgs(deps, "create", {
                  ...(input.labels.length === 0 ? {} : { labels: input.labels }),
                  ...(input.assignees.length === 0 ? {} : { assignees: input.assignees }),
                }).pipe(
                  Effect.map((fields) => ({ type, fields, closed: closedStateNames(types) })),
                );
          }),
          Effect.flatMap(({ type, fields, closed }) =>
            deps.read({
              cwd: input.cwd,
              operation: "create",
              args: [
                "boards",
                "work-item",
                "create",
                "--detect",
                "false",
                "--organization",
                scope.organization,
                "--project",
                scope.project,
                "--type",
                type,
                title.arg,
                ...(body === undefined || bodyFollows ? [] : [body.arg]),
                ...(fields.length === 0 ? [] : ["--fields", ...fields]),
              ],
              stdin: title.stdin ?? body?.stdin,
              decode: (raw) => decodeWorkItemJson(raw, closed),
            }),
          ),
          Effect.filterOrFail(
            (item) => item !== null,
            () => deps.unreadable("create", "incomplete-response"),
          ),
          Effect.tap((item) =>
            body === undefined || !bodyFollows
              ? Effect.void
              : updateWorkItem(deps, {
                  cwd: input.cwd,
                  operation: "create",
                  organization: scope.organization,
                  number: Number(item.key),
                  args: [body.arg],
                  stdin: body.stdin,
                }),
          ),
          Effect.map((item) => ({ key: item.key, displayKey: item.displayKey, url: item.url })),
        ),
      ),
    );
  };

const commentIssueHandler =
  (deps: AzureDevOpsIssueMutationDeps): NonNullable<IssueTrackerApi["comment"]> =>
  (input) =>
    deps.target("comment", input).pipe(
      Effect.flatMap((scope) =>
        deps.invokeWithBody({
          cwd: input.cwd,
          operation: "comment",
          args: witInvokeArgs({
            ...scope,
            resource: "comments",
            route: [`workItemId=${scope.number}`],
            method: "POST",
            apiVersion: "7.1-preview",
            query: ["format=markdown", "api-version=7.1-preview.4"],
          }),
          body: { text: input.body },
        }),
      ),
      Effect.asVoid,
    );

const updateIssueHandler =
  (deps: AzureDevOpsIssueMutationDeps): NonNullable<IssueTrackerApi["update"]> =>
  (input) =>
    deps.target("update", input).pipe(
      Effect.flatMap((scope) =>
        fieldArgs(deps, "update", input).pipe(Effect.map((fields) => ({ scope, fields }))),
      ),
      // `az` names a work item by id alone, so the read proves the item is the scope's own; it
      // also names the field the item keeps its text in.
      Effect.flatMap(({ scope, fields }) =>
        deps
          .workItem({ ...scope, cwd: input.cwd, operation: "update", closed: new Set() })
          .pipe(Effect.map((item) => ({ scope, fields, bodyField: item.bodyField }))),
      ),
      Effect.flatMap(({ scope, fields, bodyField }) => {
        const texts = [
          ...(input.title === undefined
            ? []
            : [{ ...AzureDevOpsCli.textOption("--title", input.title), field: false }]),
          ...(input.body === undefined
            ? []
            : bodyField === "System.Description"
              ? [{ ...AzureDevOpsCli.textOption("--description", input.body), field: false }]
              : [{ ...AzureDevOpsCli.textOption(bodyField, input.body), field: true }]),
        ];
        // az has one stdin, so each value read from it needs its own call.
        const batches =
          texts.filter((text) => text.stdin !== undefined).length > 1
            ? texts.map((text) => [text])
            : [texts];
        return Effect.forEach(
          batches,
          (batch, index) => {
            // az keeps only the last `--fields`, so every field of a call goes in one.
            const pairs = [
              ...(index === 0 ? fields : []),
              ...batch.flatMap((text) => (text.field ? [text.arg] : [])),
            ];
            return updateWorkItem(deps, {
              ...scope,
              cwd: input.cwd,
              operation: "update",
              args: [
                ...batch.flatMap((text) => (text.field ? [] : [text.arg])),
                ...(pairs.length === 0 ? [] : ["--fields", ...pairs]),
              ],
              stdin: batch.find((text) => text.stdin !== undefined)?.stdin,
            });
          },
          { discard: true },
        );
      }),
    );

const setIssueStateHandler =
  (deps: AzureDevOpsIssueMutationDeps): NonNullable<IssueTrackerApi["setState"]> =>
  (input) =>
    deps.target("setState", input).pipe(
      // `az` names a work item by id alone, so the read also proves the item is the scope's own.
      Effect.flatMap((scope) =>
        deps.workItem({ ...scope, cwd: input.cwd, operation: "setState", closed: new Set() }).pipe(
          Effect.flatMap((item) =>
            deps
              .workItemTypes({ ...scope, cwd: input.cwd, operation: "setState" })
              .pipe(Effect.map((types) => workItemStates(types, item))),
          ),
          Effect.filterOrFail(
            (states) => states.some((state) => state.name === input.state),
            () => deps.refused("setState", `This work item has no "${input.state}" state.`),
          ),
          Effect.flatMap(() =>
            updateWorkItem(deps, {
              ...scope,
              cwd: input.cwd,
              operation: "setState",
              args: ["--state", input.state],
            }),
          ),
        ),
      ),
    );

const setIssueReactionHandler =
  (deps: AzureDevOpsIssueMutationDeps): NonNullable<IssueTrackerApi["setReaction"]> =>
  (input) =>
    deps.target("setReaction", input).pipe(
      Effect.flatMap((scope) => {
        const type = azureDevOpsReactionType(input.content);
        if (input.subjectId === undefined) {
          return Effect.fail(
            deps.refused("setReaction", "Azure DevOps reactions go on comments only."),
          );
        }
        if (!/^[1-9]\d{0,9}$/.test(input.subjectId)) {
          return Effect.fail(
            deps.refused("setReaction", "The comment id names no Azure DevOps comment."),
          );
        }
        if (type === null) {
          return Effect.fail(deps.refused("setReaction", "Azure DevOps has no such reaction."));
        }
        return deps
          .run({
            cwd: input.cwd,
            operation: "setReaction",
            args: witInvokeArgs({
              ...scope,
              resource: "commentsReactions",
              route: [
                `workItemId=${scope.number}`,
                `commentId=${input.subjectId}`,
                `reactionType=${type}`,
              ],
              method: input.reacted ? "PUT" : "DELETE",
              apiVersion: "7.1-preview",
              query: ["api-version=7.1-preview.1"],
            }),
          })
          .pipe(Effect.asVoid);
      }),
    );

export function makeAzureDevOpsIssueMutations(
  deps: AzureDevOpsIssueMutationDeps,
): Pick<IssueTrackerApi, "create" | "comment" | "update" | "setState" | "setReaction"> {
  return {
    create: createIssueHandler(deps),
    comment: commentIssueHandler(deps),
    update: updateIssueHandler(deps),
    setState: setIssueStateHandler(deps),
    setReaction: setIssueReactionHandler(deps),
  };
}
