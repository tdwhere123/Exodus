/**
 * Decoders for Azure DevOps work items as `az boards` and the `wit` REST area answer them. Azure
 * keeps everything under `fields`, keyed by reference name, and a project may add fields of its
 * own, so only the ones every work item type carries are read.
 *
 * @module source-control-azure-devops/server/azureDevOpsIssueJson
 */
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import type {
  IssueActor,
  IssueComment,
  IssueEvent,
  IssueInvolvement,
  IssueLabel,
  IssueReaction,
  IssueReactionContent,
  IssueState,
} from "@exodus/contracts/workspace";
import { decodeJsonResult } from "@exodus/shared/schemaJson";
import type { TrackerIssueSummary } from "@exodus/source-control-core/server/IssueTracker";

/** Lowercased names of the states a project treats as finished, read by `closedStateNames`. */
export type ClosedStates = ReadonlySet<string>;

/** The finished states of Azure's stock processes, for a project whose types report none. */
const STOCK_CLOSED_STATES: ClosedStates = new Set([
  "closed",
  "done",
  "removed",
  "resolved",
  "completed",
]);

const FINISHED_CATEGORIES: ReadonlySet<string> = new Set(["Resolved", "Completed", "Removed"]);

/** The stock Basic, Agile and Scrum states, for a work item whose type reports none. */
const STOCK_STATES: ReadonlyArray<IssueState> = [
  { category: "open", name: "New" },
  { category: "open", name: "To Do" },
  { category: "open", name: "Active" },
  { category: "open", name: "Doing" },
  { category: "closed", name: "Resolved" },
  { category: "closed", name: "Done" },
  { category: "closed", name: "Closed" },
  { category: "closed", name: "Removed" },
];

type WorkItemTypes = ReadonlyArray<{
  readonly name: string;
  readonly states?: ReadonlyArray<{ readonly name: string; readonly category: string }> | undefined;
}>;

/**
 * A project's finished states, from its work item types' state categories. Custom processes
 * name their own columns, so the category, not the name, says whether one is finished.
 */
export function closedStateNames(types: WorkItemTypes): ClosedStates {
  const names = types.flatMap((type) =>
    (type.states ?? []).flatMap((state) =>
      FINISHED_CATEGORIES.has(state.category) ? [state.name.toLowerCase()] : [],
    ),
  );
  return names.length === 0 ? STOCK_CLOSED_STATES : new Set(names);
}

const Identity = Schema.Struct({
  displayName: Schema.optional(Schema.NullOr(Schema.String)),
  uniqueName: Schema.optional(Schema.NullOr(Schema.String)),
  imageUrl: Schema.optional(Schema.NullOr(Schema.String)),
});

/** WIQL answers an identity as an object; a project rule can leave a plain "Name <email>" string. */
const IdentityValue = Schema.NullOr(Schema.Union([Identity, Schema.String]));

const Fields = Schema.Struct({
  "System.CommentCount": Schema.optional(Schema.NullOr(Schema.Int)),
  "System.Title": Schema.optional(Schema.NullOr(Schema.String)),
  "System.State": Schema.optional(Schema.NullOr(Schema.String)),
  "System.CreatedDate": Schema.optional(Schema.NullOr(Schema.String)),
  "System.ChangedDate": Schema.optional(Schema.NullOr(Schema.String)),
  "Microsoft.VSTS.Common.ClosedDate": Schema.optional(Schema.NullOr(Schema.String)),
  "System.Description": Schema.optional(Schema.NullOr(Schema.String)),
  "Microsoft.VSTS.TCM.ReproSteps": Schema.optional(Schema.NullOr(Schema.String)),
  "System.Tags": Schema.optional(Schema.NullOr(Schema.String)),
  "System.TeamProject": Schema.optional(Schema.NullOr(Schema.String)),
  "System.WorkItemType": Schema.optional(Schema.NullOr(Schema.String)),
  "System.CreatedBy": Schema.optional(IdentityValue),
  "System.AssignedTo": Schema.optional(IdentityValue),
});

const Relation = Schema.Struct({ rel: Schema.String, url: Schema.String });

const WorkItem = Schema.Struct({
  id: Schema.Int,
  url: Schema.optional(Schema.NullOr(Schema.String)),
  fields: Schema.optional(Schema.NullOr(Fields)),
  relations: Schema.optional(Schema.NullOr(Schema.Array(Relation))),
});

const decodeWorkItemList = decodeJsonResult(
  Schema.Struct({ value: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))) }),
);
const decodeWorkItem = decodeJsonResult(WorkItem);

const ISSUE_REST_API_VERSION = "7.1";

/** A `wit` REST route, addressed by resource and route parameters rather than by URL. */
export function witInvokeArgs(input: {
  readonly organization: string;
  readonly project: string;
  readonly resource: string;
  readonly route?: ReadonlyArray<string>;
  readonly query?: ReadonlyArray<string>;
  readonly method?: string;
  readonly apiVersion?: string;
}): ReadonlyArray<string> {
  return [
    "devops",
    "invoke",
    "--detect",
    "false",
    "--organization",
    input.organization,
    "--area",
    "wit",
    "--resource",
    input.resource,
    "--api-version",
    input.apiVersion ?? ISSUE_REST_API_VERSION,
    "--route-parameters",
    `project=${input.project}`,
    ...(input.route ?? []),
    ...(input.query === undefined || input.query.length === 0
      ? []
      : ["--query-parameters", ...input.query]),
    ...(input.method === undefined ? [] : ["--http-method", input.method]),
  ];
}

export const ISSUE_LIST_FIELDS = [
  "System.Id",
  "System.Title",
  "System.State",
  "System.CreatedDate",
  "System.ChangedDate",
  "System.CreatedBy",
  "System.AssignedTo",
  "System.CommentCount",
  "System.Tags",
  "System.TeamProject",
  "Microsoft.VSTS.Common.ClosedDate",
];

export const decodeWiqlJson = decodeJsonResult(
  Schema.Struct({
    workItems: Schema.optional(Schema.NullOr(Schema.Array(Schema.Struct({ id: Schema.Int })))),
  }),
);
export const decodeWorkItemTypesJson = decodeJsonResult(
  Schema.Struct({
    value: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        isDisabled: Schema.optional(Schema.Boolean),
        states: Schema.optional(
          Schema.Array(Schema.Struct({ name: Schema.String, category: Schema.String })),
        ),
      }),
    ),
  }),
);
export const decodeTagsJson = decodeJsonResult(
  Schema.Struct({ value: Schema.Array(Schema.Struct({ name: Schema.String })) }),
);
export const decodeTeamsJson = decodeJsonResult(Schema.Array(Schema.Struct({ id: Schema.String })));
export const decodeMembersJson = decodeJsonResult(
  Schema.Array(
    Schema.Struct({
      identity: Schema.Struct({
        uniqueName: Schema.String,
        displayName: Schema.optional(Schema.NullOr(Schema.String)),
        imageUrl: Schema.optional(Schema.NullOr(Schema.String)),
        isContainer: Schema.optional(Schema.Boolean),
      }),
    }),
  ),
);

/** The parts of an `organization/project` scope, as the organization URL and the project name. */
export function parseScope(
  host: string,
  scope: string,
): { readonly organization: string; readonly project: string } | null {
  const parts = scope.split("/").flatMap((part) => part.trim() || []);
  // `az` replaces a value starting with `@` by the contents of that local file.
  if (parts.some((part) => part.startsWith("@"))) return null;
  // A legacy organization is its hostname, so its scope may be the project alone.
  if (host.toLowerCase().endsWith(".visualstudio.com")) {
    const project = parts.length === 1 || parts.length === 2 ? parts.at(-1) : undefined;
    return project === undefined ? null : { organization: `https://${host}`, project };
  }
  if (parts.length !== 2) return null;
  const [organization, project] = parts as [string, string];
  return { organization: `https://${host}/${encodeURIComponent(organization)}`, project };
}

export function parseWorkItemNumber(key: string): number | null {
  return /^[1-9]\d{0,9}$/.test(key) ? Number(key) : null;
}

/** WIQL string literals are single-quoted and escape a quote by doubling it. */
export function wiqlQuoted(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function wiqlInvolvementClause(involvement: IssueInvolvement): string {
  switch (involvement) {
    case "assigned":
      return " AND [System.AssignedTo] = @Me";
    case "authored":
      return " AND [System.CreatedBy] = @Me";
    // WIQL over REST has no way to ask who was mentioned (`@RecentMentions` is a web portal
    // macro), so a mention filter has nothing to narrow by.
    case "mentioned":
    case "all":
      return "";
  }
}

export function wiqlStateClause(
  state: "all" | "open" | "closed",
  closedStates: ClosedStates,
): string {
  const closed = `(${[...closedStates].map(wiqlQuoted).join(", ")})`;
  switch (state) {
    case "open":
      return ` AND [System.State] NOT IN ${closed}`;
    case "closed":
      return ` AND [System.State] IN ${closed}`;
    case "all":
      return "";
  }
}

/** `<iso date the list is sorted by>|<id>` of the last row handed over, where the next page starts. */
export function parseIssueListCursor(
  cursor: string,
): { readonly date: string; readonly id: number } | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\|([1-9]\d{0,9})$/.exec(cursor);
  return match === null ? null : { date: match[1]!, id: Number(match[2]) };
}

export function toAssigneeCandidates(
  members: ReadonlyArray<
    ReadonlyArray<{
      readonly identity: {
        readonly uniqueName: string;
        readonly displayName?: string | null | undefined;
        readonly imageUrl?: string | null | undefined;
        readonly isContainer?: boolean | undefined;
      };
    }>
  >,
) {
  const byLogin = new Map<
    string,
    { id: string; login: string; name: string | null; avatarUrl: string | null }
  >();
  for (const { identity } of members.flat()) {
    const login = identity.uniqueName.trim();
    if (identity.isContainer || login.length === 0 || byLogin.has(login.toLowerCase())) continue;
    byLogin.set(login.toLowerCase(), {
      id: login,
      login,
      name: identity.displayName?.trim() || null,
      avatarUrl: identity.imageUrl?.trim() || null,
    });
  }
  return [...byLogin.values()];
}

type DecodeFailure =
  ReturnType<typeof decodeWorkItem> extends Result.Result<unknown, infer E> ? E : never;

function trimmed(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  return text.length > 0 ? text : null;
}

/**
 * The organization link `az` returns addresses the REST resource, which is not a page anybody can
 * open. The one a reader wants is the board's own item, which Azure spells this way.
 */
function browserUrl(
  apiUrl: string | null | undefined,
  id: number,
  project: string | null,
): string | null {
  if (apiUrl === null || apiUrl === undefined || project === null) return null;
  const match = /^(https?:\/\/([^/]+))(?:\/([^/]+))?(?:\/[^/]+)?\/_apis\/wit\/workItems\//i.exec(
    apiUrl,
  );
  if (match === null) return null;
  const [, origin, host, organization] = match;
  // A legacy organization is its hostname, so whatever the path starts with is a project.
  const base = host!.toLowerCase().endsWith(".visualstudio.com")
    ? origin
    : organization === undefined
      ? null
      : `${origin}/${organization}`;
  return base === null ? null : `${base}/${encodeURIComponent(project)}/_workitems/edit/${id}`;
}

function toActor(value: typeof IdentityValue.Type | undefined): IssueActor | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const login = trimmed(value);
    return login === null ? null : { login, name: null, avatarUrl: null };
  }
  const login = trimmed(value.uniqueName) ?? trimmed(value.displayName);
  return login === null
    ? null
    : { login, name: trimmed(value.displayName), avatarUrl: trimmed(value.imageUrl) };
}

function toIssueState(name: string | null | undefined, closed: ClosedStates): IssueState {
  const state = trimmed(name) ?? "New";
  return { category: closed.has(state.toLowerCase()) ? "closed" : "open", name: state };
}

/** Azure keeps tags as one `; `-separated string, with no colour anywhere. */
function toLabels(tags: string | null | undefined): ReadonlyArray<IssueLabel> {
  return [...new Set((tags ?? "").split(";").flatMap((tag) => trimmed(tag) ?? []))].map((name) => ({
    name,
    color: null,
  }));
}

/** The field a work item keeps its text in, which is the one an edit of its body writes. */
export type BodyField = "System.Description" | "Microsoft.VSTS.TCM.ReproSteps";

export interface AzureDevOpsWorkItem extends TrackerIssueSummary {
  readonly body: string;
  readonly bodyField: BodyField;
  readonly project: string | null;
  readonly workItemType: string | null;
  readonly relations: ReadonlyArray<typeof Relation.Type>;
}

/** A Bug has Repro Steps where other types have a Description, and in Agile and CMMI no Description. */
function bodyFieldOf(fields: typeof Fields.Type): BodyField {
  const bug = trimmed(fields["System.WorkItemType"])?.toLowerCase() === "bug";
  return trimmed(fields["System.Description"]) === null &&
    (bug || trimmed(fields["Microsoft.VSTS.TCM.ReproSteps"]) !== null)
    ? "Microsoft.VSTS.TCM.ReproSteps"
    : "System.Description";
}

/** Null for a row this cannot place: no title, no dates, or no project to build a link from. */
function toWorkItem(raw: typeof WorkItem.Type, closed: ClosedStates): AzureDevOpsWorkItem | null {
  const fields = raw.fields ?? {};
  const title = trimmed(fields["System.Title"]);
  const createdAt = trimmed(fields["System.CreatedDate"]);
  const updatedAt = trimmed(fields["System.ChangedDate"]) ?? createdAt;
  const project = trimmed(fields["System.TeamProject"]);
  const url = browserUrl(raw.url, raw.id, project);
  if (raw.id <= 0 || title === null || createdAt === null || updatedAt === null || url === null) {
    return null;
  }
  const assignee = toActor(fields["System.AssignedTo"]);
  const bodyField = bodyFieldOf(fields);
  return {
    key: String(raw.id),
    displayKey: `#${raw.id}`,
    title,
    url,
    author: toActor(fields["System.CreatedBy"]),
    state: toIssueState(fields["System.State"], closed),
    createdAt,
    updatedAt,
    closedAt: trimmed(fields["Microsoft.VSTS.Common.ClosedDate"]),
    assignees: assignee === null ? [] : [assignee],
    labels: toLabels(fields["System.Tags"]),
    commentCount: Math.max(0, fields["System.CommentCount"] ?? 0),
    body: fields[bodyField] ?? "",
    bodyField,
    project,
    workItemType: trimmed(fields["System.WorkItemType"]),
    relations: raw.relations ?? [],
  };
}

/**
 * The states a work item can be in: its own type's, in the order Azure lists them, which differ
 * per type and per process. The item's current state is always among them, even when the type
 * could not be read and the stock list stands in.
 */
export function workItemStates(
  types: WorkItemTypes,
  item: Pick<AzureDevOpsWorkItem, "workItemType" | "state">,
): ReadonlyArray<IssueState> {
  const type = types.find((entry) => entry.name.toLowerCase() === item.workItemType?.toLowerCase());
  const own = (type?.states ?? []).flatMap((state): ReadonlyArray<IssueState> => {
    const name = trimmed(state.name);
    return name === null
      ? []
      : [{ category: FINISHED_CATEGORIES.has(state.category) ? "closed" : "open", name }];
  });
  const states = own.length === 0 ? STOCK_STATES : own;
  return states.some((state) => state.name === item.state.name) ? states : [...states, item.state];
}

/** The `{ count, value }` page `wit/workitemsbatch` answers; a row this cannot place is skipped. */
export function decodeWorkItemsJson(
  raw: string,
  closed: ClosedStates,
): Result.Result<ReadonlyArray<AzureDevOpsWorkItem>, DecodeFailure> {
  return Result.map(decodeWorkItemList(raw), (page) =>
    forgeHttp
      .collectValidItems(WorkItem, page.value ?? [])
      .flatMap((item) => toWorkItem(item, closed) ?? []),
  );
}

/** Null where az answered with a work item this cannot place, which the caller reports as such. */
export function decodeWorkItemJson(
  raw: string,
  closed: ClosedStates,
): Result.Result<AzureDevOpsWorkItem | null, DecodeFailure> {
  return Result.map(decodeWorkItem(raw), (item) => toWorkItem(item, closed));
}

/** Azure names comment reactions after its own icons; the six it has map onto the contract's. */
const CONTENT_BY_REACTION: Readonly<Record<string, IssueReactionContent>> = {
  like: "thumbs-up",
  dislike: "thumbs-down",
  heart: "heart",
  hooray: "hooray",
  smile: "laugh",
  confused: "confused",
};

export function azureDevOpsReactionType(content: IssueReactionContent): string | null {
  return Object.entries(CONTENT_BY_REACTION).find(([, mapped]) => mapped === content)?.[0] ?? null;
}

const Comment = Schema.Struct({
  id: Schema.Int,
  text: Schema.optional(Schema.NullOr(Schema.String)),
  createdDate: Schema.String,
  createdBy: Schema.optional(Schema.NullOr(Identity)),
  isDeleted: Schema.optional(Schema.Boolean),
  reactions: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          type: Schema.String,
          count: Schema.Int,
          isCurrentUserEngaged: Schema.optional(Schema.Boolean),
        }),
      ),
    ),
  ),
});

const CommentsPage = Schema.Struct({
  comments: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
  continuationToken: Schema.optional(Schema.NullOr(Schema.String)),
});

const decodeCommentsPage = decodeJsonResult(CommentsPage);

function toReactions(raw: (typeof Comment.Type)["reactions"]): ReadonlyArray<IssueReaction> {
  return (raw ?? []).flatMap((reaction) => {
    const content = CONTENT_BY_REACTION[reaction.type.toLowerCase()];
    return content === undefined || reaction.count <= 0
      ? []
      : [
          {
            content,
            count: reaction.count,
            // Azure counts reactions and says whether the reader is among them, but names nobody.
            actors: [],
            viewerHasReacted: reaction.isCurrentUserEngaged ?? false,
          },
        ];
  });
}

export function decodeCommentsJson(
  raw: string,
): Result.Result<
  { readonly comments: ReadonlyArray<IssueComment>; readonly nextCursor: string | null },
  DecodeFailure
> {
  return Result.map(decodeCommentsPage(raw), (page) => ({
    comments: forgeHttp.collectValidItems(Comment, page.comments ?? []).flatMap((comment) =>
      comment.isDeleted === true
        ? []
        : [
            {
              id: String(comment.id),
              author: toActor(comment.createdBy),
              body: comment.text ?? "",
              createdAt: comment.createdDate,
              url: null,
              reactions: toReactions(comment.reactions),
            },
          ],
    ),
    nextCursor: trimmed(page.continuationToken),
  }));
}

const FieldChange = Schema.Struct({
  oldValue: Schema.optional(Schema.Unknown),
  newValue: Schema.optional(Schema.Unknown),
});

const Update = Schema.Struct({
  id: Schema.Int,
  revisedDate: Schema.String,
  revisedBy: Schema.optional(Schema.NullOr(Identity)),
  fields: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, FieldChange))),
});

const decodeUpdatesPage = decodeJsonResult(
  Schema.Struct({ value: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))) }),
);
const decodeIdentityValue = forgeHttp.cachedUnknownExitDecoder(IdentityValue);

function identityLogin(value: unknown): string | null {
  const decoded = decodeIdentityValue(value);
  return Exit.isSuccess(decoded) ? (toActor(decoded.value)?.login ?? null) : null;
}

/**
 * The timeline, read out of each revision's field changes, with how many updates the page held.
 * `revisedDate` is when a revision was superseded, `9999-01-01` on the newest, so an event is
 * dated by the revision's changed date where Azure states one.
 */
export function decodeUpdatesJson(
  raw: string,
  closed: ClosedStates,
): Result.Result<
  { readonly events: ReadonlyArray<IssueEvent>; readonly count: number },
  DecodeFailure
> {
  return Result.map(decodeUpdatesPage(raw), (page) => ({
    count: (page.value ?? []).length,
    events: forgeHttp.collectValidItems(Update, page.value ?? []).flatMap((update) => {
      if (update.id === 1) return [];
      const { id, revisedBy, revisedDate } = update;
      const fields = update.fields ?? {};
      const changedDate = fields["System.ChangedDate"]?.newValue;
      const createdAt = typeof changedDate === "string" ? changedDate : revisedDate;
      const events: IssueEvent[] = [];
      const add = (kind: IssueEvent["kind"], detail: string | null) =>
        events.push({
          id: `update-${id}-${events.length}`,
          kind,
          actor: toActor(revisedBy),
          createdAt,
          detail,
        });
      const state = fields["System.State"];
      if (typeof state?.oldValue === "string" && typeof state.newValue === "string") {
        const was = toIssueState(state.oldValue, closed);
        const now = toIssueState(state.newValue, closed);
        add(
          was.category === now.category
            ? "state-changed"
            : now.category === "closed"
              ? "closed"
              : "reopened",
          now.name,
        );
      }
      const title = fields["System.Title"];
      if (typeof title?.oldValue === "string" && typeof title.newValue === "string") {
        add("renamed", trimmed(title.newValue));
      }
      const tags = fields["System.Tags"];
      if (tags !== undefined) {
        const before = toLabels(typeof tags.oldValue === "string" ? tags.oldValue : null);
        const after = toLabels(typeof tags.newValue === "string" ? tags.newValue : null);
        for (const tag of before)
          if (!after.some((label) => label.name === tag.name)) add("unlabeled", tag.name);
        for (const tag of after)
          if (!before.some((label) => label.name === tag.name)) add("labeled", tag.name);
      }
      const assigned = fields["System.AssignedTo"];
      if (assigned !== undefined) {
        const before = identityLogin(assigned.oldValue);
        const after = identityLogin(assigned.newValue);
        if (before !== after) {
          if (before !== null) add("unassigned", before);
          if (after !== null) add("assigned", after);
        }
      }
      return events;
    }),
  }));
}

/** A relation that links a pull request, as Azure spells it: `vstfs:///Git/PullRequestId/{project}/{repo}/{id}`. */
export function pullRequestNumberOf(relation: typeof Relation.Type): number | null {
  if (relation.rel !== "ArtifactLink") return null;
  const match = /^vstfs:\/\/\/Git\/PullRequestId\/(.+)$/.exec(relation.url);
  if (match === null) return null;
  const number = decodeURIComponent(match[1]!).split("/").at(-1) ?? "";
  return /^[1-9]\d{0,9}$/.test(number) ? Number(number) : null;
}
