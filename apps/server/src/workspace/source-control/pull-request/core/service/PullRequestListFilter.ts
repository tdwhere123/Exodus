import {
  PullRequestOperationError,
  PullRequestUnavailableError,
  resolvePullRequestAuthorFilter,
  type PullRequestActor,
  type PullRequestFilterOptionsInput,
  type PullRequestLabel,
  type PullRequestListEntry,
  type PullRequestListFilters,
  type PullRequestListInput,
  type PullRequestListResult,
  type PullRequestListStatsInput,
  type PullRequestProviderSummary,
  type PullRequestReferenceCandidate,
  type PullRequestDiffStat,
} from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import {
  type ProviderChangeRequest,
  type ProviderFilterOptionPage,
  type ProviderListCursor,
} from "@exodus/source-control-core/server/PullRequestProvider";
import {
  DEFAULT_REPOSITORY_LIST_LIMIT,
  REPOSITORY_CONCURRENCY,
  isProviderUnusable,
  observeRead,
  providerDetail,
} from "./PullRequestServiceShared.ts";
import type { ResolvedViewer } from "./PullRequestViewer.ts";
import {
  routingCredential,
  type ListCursor,
  type PullRequestError,
  type RepositoryBatch,
  type SupportedProject,
  type UnavailableRequirementOf,
  type WorkspaceProjects,
} from "../pullRequestTypes.ts";

const REPOSITORY_SEARCH_CHUNK = 100;
const FILTERED_LIST_READS = 5;
const FILTER_OPTIONS_LIMIT = 100;
const LIST_CURSOR_PATTERN =
  /^(?<updatedBefore>.+)\|(?<delivered>\d+)(?:\|(?<seenAt>[0-9,]*)(?:\|(?<resumeAfter>.*))?)?$/;

export const listCursorKey = (host: string, repository: string) =>
  `${host} ${repository.toLowerCase()}`;

export const parseListCursor = (raw: string): ListCursor | null => {
  const match = LIST_CURSOR_PATTERN.exec(raw);
  if (match === null) return null;
  const seenAt = match[3];
  return {
    updatedBefore: match[1]!,
    delivered: Number(match[2]),
    seenAt: seenAt === undefined ? [] : seenAt.split(",").map(Number),
    ...(match[4] === undefined ? {} : { resumeAfter: match[4] }),
  };
};

export const listCursorAt = (
  previous: ListCursor | undefined,
  boundary: string,
  fetched: ReadonlyArray<ProviderChangeRequest>,
  deliveredCount: number,
  resumeAfter?: string,
): string => {
  const seenAt = new Set([
    ...(previous?.updatedBefore === boundary ? previous.seenAt : []),
    ...fetched.filter((item) => item.updatedAt === boundary).map((item) => item.number),
  ]);
  const cursor = `${boundary}|${(previous?.delivered ?? 0) + deliveredCount}|${[...seenAt].join(",")}`;
  return resumeAfter === undefined ? cursor : `${cursor}|${resumeAfter}`;
};

export const nextListCursor = (
  previous: ListCursor | undefined,
  fetched: ReadonlyArray<ProviderChangeRequest>,
  delivered: ReadonlyArray<ProviderChangeRequest>,
  cursorAdvance = delivered.length,
  resumeAfter?: string,
): string | null => {
  if (fetched.length === 0) return null;
  const oldest = fetched.reduce((left, right) => (right.updatedAt < left.updatedAt ? right : left));
  return listCursorAt(previous, oldest.updatedAt, fetched, cursorAdvance, resumeAfter);
};

export const rankFilterOptions = <A>(
  pages: ReadonlyArray<ProviderFilterOptionPage<A>>,
  input: {
    readonly query: string | undefined;
    readonly keyOf: (item: A) => string;
    readonly textsOf: (item: A) => ReadonlyArray<string | null>;
    readonly hostOrder?: boolean;
  },
): { readonly items: ReadonlyArray<A>; readonly truncated: boolean } => {
  const query = input.query?.trim().toLowerCase() ?? "";
  const unique = new Map<string, A>();
  for (const page of pages) {
    for (const item of page.items) {
      const key = input.keyOf(item).toLowerCase();
      if (!unique.has(key)) unique.set(key, item);
    }
  }
  const rank = (item: A) => {
    const texts = input.textsOf(item).flatMap((text) => (text ? [text.toLowerCase()] : []));
    if (query.length === 0) return 0;
    if (texts.includes(query)) return 0;
    if (texts.some((text) => text.startsWith(query))) return 1;
    if (texts.some((text) => text.includes(query))) return 2;
    return null;
  };
  const ranked = [...unique.values()]
    .flatMap((item) => {
      const score = rank(item);
      return score === null ? [] : [{ item, score, key: input.keyOf(item) }];
    })
    .toSorted(
      (left, right) =>
        left.score - right.score ||
        (input.hostOrder === true
          ? 0
          : left.key.localeCompare(right.key, undefined, { sensitivity: "base" })),
    );
  return {
    items: ranked.slice(0, FILTER_OPTIONS_LIMIT).map(({ item }) => item),
    truncated: ranked.length > FILTER_OPTIONS_LIMIT || pages.some((page) => page.truncated),
  };
};

export const matchesRowFilters = (
  item: ProviderChangeRequest,
  filters: PullRequestListFilters | undefined,
  viewer: string,
): boolean => {
  if (filters === undefined) return true;
  const labels = new Set(item.labels.map((label) => label.name.trim().toLowerCase()));
  const holds = (label: string) => labels.has(label.trim().toLowerCase());
  return (
    (filters.draft === undefined || item.isDraft === (filters.draft === "only")) &&
    (filters.review === undefined ||
      item.reviewDecision === undefined ||
      (filters.review === "none"
        ? item.reviewDecision === null
        : item.reviewDecision === filters.review)) &&
    (filters.checks === undefined ||
      item.checksState === undefined ||
      item.checksState === filters.checks) &&
    (filters.labels === undefined || filters.labels.every((group) => group.some(holds))) &&
    (filters.excludedLabels === undefined || !filters.excludedLabels.some(holds)) &&
    (filters.author === undefined ||
      item.author?.login.toLowerCase() ===
        resolvePullRequestAuthorFilter(filters.author, viewer).toLowerCase())
  );
};

export const toListEntry = (input: {
  readonly project: SupportedProject;
  readonly item: ProviderChangeRequest;
  readonly viewer: string;
  readonly observedAt: number;
}): PullRequestListEntry => {
  const viewer = input.viewer.toLowerCase();
  return {
    ...(input.item.stack === undefined ? {} : { stack: input.item.stack }),
    provider: input.project.api.kind,
    host: input.project.host,
    projectId: input.project.project.id,
    projectTitle: input.project.project.title,
    repository: input.project.repository,
    number: input.item.number,
    title: input.item.title,
    url: input.item.url,
    author: input.item.author,
    headBranch: input.item.headBranch,
    baseBranch: input.item.baseBranch,
    state: input.item.state,
    isDraft: input.item.isDraft,
    mergeability: input.item.mergeability,
    ...(input.item.rebaseRequired === undefined
      ? {}
      : { rebaseRequired: input.item.rebaseRequired }),
    additions: input.item.additions,
    deletions: input.item.deletions,
    createdAt: input.item.createdAt,
    updatedAt: input.item.updatedAt,
    observedAt: input.observedAt,
    ...(input.item.checksState === undefined || input.item.checksState === null
      ? {}
      : { checksState: input.item.checksState }),
    ...(input.item.visibility === undefined ? {} : { visibility: input.item.visibility }),
    viewerReviewRequested:
      input.item.author?.login.toLowerCase() !== viewer &&
      input.item.reviewRequestLogins.some((login) => login.toLowerCase() === viewer),
    labels: input.item.labels,
    ...(input.item.reviewDecision === undefined || input.item.reviewDecision === null
      ? {}
      : { reviewDecision: input.item.reviewDecision }),
  };
};

const decodeCursors = (
  cursors: PullRequestListInput["cursors"],
): Effect.Effect<ReadonlyMap<string, ListCursor> | null, PullRequestError> => {
  if (cursors === undefined) return Effect.succeed(null);
  const decoded = new Map<string, ListCursor>();
  for (const [key, raw] of Object.entries(cursors)) {
    const cursor = parseListCursor(raw);
    if (cursor === null) {
      return Effect.fail(
        new PullRequestOperationError({
          operation: "list",
          detail: "The list could not be carried on from where it left off.",
        }),
      );
    }
    decoded.set(key, cursor);
  }
  return Effect.succeed(decoded);
};

type ListReadContext = {
  readonly input: PullRequestListInput;
  readonly viewers: Record<string, string>;
  readonly limit: number;
  readonly continuation: ReadonlyMap<string, ListCursor> | null;
};

const cursorOf = (ctx: ListReadContext, project: SupportedProject): ListCursor | undefined =>
  ctx.continuation?.get(project.cursorKey);

const readListSlice = (
  ctx: ListReadContext,
  project: SupportedProject,
  cursor: ListCursor | undefined,
): Effect.Effect<RepositoryBatch> => {
  const viewer = ctx.viewers[project.host]!;
  const key = project.cursorKey;
  return project.api
    .listChangeRequests({
      cwd: project.project.workspaceRoot,
      repository: project.repository,
      host: project.host,
      state: ctx.input.state,
      involvement: ctx.input.involvement ?? "all",
      viewer,
      limit: ctx.limit,
      query: ctx.input.query,
      filters: ctx.input.filters,
      ...(cursor === undefined
        ? {}
        : {
            cursor: {
              updatedBefore: cursor.updatedBefore,
              delivered: cursor.delivered,
              seenAt: cursor.seenAt,
              resumeAfter: cursor.resumeAfter,
            } satisfies ProviderListCursor,
          }),
    })
    .pipe(
      observeRead,
      Effect.map(({ value: page, observedAt }): RepositoryBatch => {
        const items =
          cursor === undefined
            ? page.items
            : page.items.filter(
                (item) =>
                  item.updatedAt !== cursor.updatedBefore || !cursor.seenAt.includes(item.number),
              );
        return {
          key,
          entries: items
            .filter((item) => matchesRowFilters(item, ctx.input.filters, viewer))
            .map((item) => toListEntry({ project, item, viewer, observedAt })),
          errors: [],
          truncated: page.truncated,
          nextCursor:
            page.continues && page.truncated
              ? nextListCursor(cursor, page.items, items, page.cursorAdvance, page.resumeAfter)
              : null,
        };
      }),
      Effect.catch((error): Effect.Effect<RepositoryBatch> =>
        Effect.succeed({
          key,
          entries: [],
          errors: [
            {
              projectId: project.project.id,
              projectTitle: project.project.title,
              message:
                error.accessHint === undefined
                  ? `${project.repository} could not be read.`
                  : `${project.repository} could not be read. ${error.accessHint}`,
            },
          ],
          truncated: false,
          nextCursor: null,
        }),
      ),
    );
};

const readListRepository = (
  ctx: ListReadContext,
  project: SupportedProject,
): Effect.Effect<RepositoryBatch> => {
  const fill = (batch: RepositoryBatch, reads: number): Effect.Effect<RepositoryBatch> => {
    const cursor = batch.nextCursor === null ? null : parseListCursor(batch.nextCursor);
    if (
      ctx.input.filters === undefined ||
      cursor === null ||
      batch.entries.length >= ctx.limit ||
      reads >= FILTERED_LIST_READS
    ) {
      return Effect.succeed(batch);
    }
    return readListSlice(ctx, project, cursor).pipe(
      Effect.flatMap((next) =>
        next.errors.length > 0
          ? Effect.succeed(batch)
          : fill({ ...next, entries: [...batch.entries, ...next.entries] }, reads + 1),
      ),
    );
  };
  return readListSlice(ctx, project, cursorOf(ctx, project)).pipe(
    Effect.flatMap((batch) => fill(batch, 1)),
  );
};

const readListTogether = (
  ctx: ListReadContext,
  chunk: ReadonlyArray<SupportedProject>,
): Effect.Effect<ReadonlyArray<RepositoryBatch>> => {
  const first = chunk[0]!;
  const readAcross = first.api.listChangeRequestsAcross;
  const separately = () =>
    Effect.forEach(chunk, (project) => readListRepository(ctx, project), {
      concurrency: REPOSITORY_CONCURRENCY,
    });
  if (readAcross === undefined) return separately();
  const viewer = ctx.viewers[first.host]!;
  const cursor = cursorOf(ctx, first);
  return readAcross({
    cwd: first.project.workspaceRoot,
    host: first.host,
    repositories: chunk.map((project) => project.repository),
    state: ctx.input.state,
    involvement: ctx.input.involvement ?? "all",
    viewer,
    limit: ctx.limit,
    query: ctx.input.query,
    filters: ctx.input.filters,
    ...(cursor === undefined
      ? {}
      : {
          cursor: {
            updatedBefore: cursor.updatedBefore,
            delivered: cursor.delivered,
            seenAt: chunk.flatMap((project) =>
              (cursorOf(ctx, project)?.seenAt ?? []).map((number) => ({
                repository: project.repository,
                number,
              })),
            ),
          },
        }),
  }).pipe(
    observeRead,
    Effect.flatMap(({ value: page, observedAt }) =>
      fileAcrossRows(ctx, chunk, page, observedAt, viewer),
    ),
    Effect.catch(separately),
  );
};

const fileAcrossRows = (
  ctx: ListReadContext,
  chunk: ReadonlyArray<SupportedProject>,
  page: {
    readonly items: ReadonlyArray<ProviderChangeRequest>;
    readonly truncated: boolean;
    readonly unresolved?: ReadonlyArray<string>;
  },
  observedAt: number,
  viewer: string,
): Effect.Effect<ReadonlyArray<RepositoryBatch>> => {
  const rows = new Map<string, Array<ProviderChangeRequest>>();
  for (const item of page.items) {
    const key = item.repository.trim().toLowerCase();
    const held = rows.get(key);
    if (held === undefined) rows.set(key, [item]);
    else held.push(item);
  }
  const unresolved = new Set((page.unresolved ?? []).map((repository) => repository.trim().toLowerCase()));
  const boundary = page.items.reduce<string | null>(
    (oldest, item) => (oldest === null || item.updatedAt < oldest ? item.updatedAt : oldest),
    null,
  );
  return Effect.forEach(
    chunk,
    (project): Effect.Effect<RepositoryBatch> => {
      const key = project.repository.trim().toLowerCase();
      const fetched = rows.get(key) ?? [];
      if (fetched.length === 0 && unresolved.has(key)) return readListRepository(ctx, project);
      const cursorHere = cursorOf(ctx, project);
      const items =
        cursorHere === undefined
          ? fetched
          : fetched.filter(
              (item) =>
                item.updatedAt !== cursorHere.updatedBefore ||
                !cursorHere.seenAt.includes(item.number),
            );
      return Effect.succeed({
        key: project.cursorKey,
        entries: items
          .filter((item) => matchesRowFilters(item, ctx.input.filters, viewer))
          .map((item) => toListEntry({ project, item, viewer, observedAt })),
        errors: [],
        truncated: page.truncated,
        nextCursor:
          page.truncated && boundary !== null
            ? listCursorAt(cursorHere, boundary, fetched, items.length)
            : null,
      });
    },
    { concurrency: REPOSITORY_CONCURRENCY },
  );
};

const assembleListProviders = (
  viewerResults: ReadonlyArray<ResolvedViewer>,
  projects: ReadonlyArray<SupportedProject>,
  unimplemented: WorkspaceProjects["unimplemented"],
  refinedProjectIdsByHost: WorkspaceProjects["refinedProjectIdsByHost"],
  projectCounts: ReadonlyMap<string, number>,
  requirementOf: UnavailableRequirementOf,
): ReadonlyArray<PullRequestProviderSummary> => [
  ...viewerResults.map((result) => {
    const capabilities = projects.find((project) => project.host === result.host)?.api.capabilities;
    return {
      host: result.host,
      kind: result.kind,
      searchesOnHost: capabilities?.search ?? false,
      actions: capabilities?.actions ?? [],
      projectCount: projectCounts.get(result.host) ?? 1,
      projectIds: refinedProjectIdsByHost.get(result.host),
      configured: result.viewer !== null,
      detail: result.error === null ? null : providerDetail(requirementOf, result.error),
    };
  }),
  ...[...unimplemented].map(([host, { kind, projectCount }]) => ({
    host,
    kind,
    searchesOnHost: false,
    actions: [],
    projectCount,
    projectIds: refinedProjectIdsByHost.get(host),
    configured: false,
    detail: "This host cannot be browsed here yet.",
  })),
];

const emptyListResult = (
  viewers: Record<string, string>,
  providers: ReadonlyArray<PullRequestProviderSummary>,
  unreadable: PullRequestListResult["errors"],
  viewerResults: ReadonlyArray<ResolvedViewer>,
  selected: ReadonlyArray<SupportedProject>,
  toPullRequestError: (operation: string) => (error: Parameters<typeof isProviderUnusable>[0]) => PullRequestError,
): Effect.Effect<PullRequestListResult, PullRequestError> => {
  const listResult: PullRequestListResult = {
    viewers: viewers as PullRequestListResult["viewers"],
    providers,
    entries: [],
    errors: unreadable,
    truncated: false,
    nextCursors: {},
  };
  const errors = viewerResults.flatMap((result) =>
    result.error === null || !selected.some(({ host }) => host === result.host)
      ? []
      : [result.error],
  );
  const blocking = errors.find(isProviderUnusable) ?? errors[0];
  if (blocking) {
    const error = toPullRequestError("list")(blocking);
    return error._tag === "PullRequestUnavailableError"
      ? Effect.fail(new PullRequestUnavailableError({ ...error, listResult }))
      : Effect.fail(new PullRequestOperationError({ ...error, listResult }));
  }
  return Effect.succeed(listResult);
};

const dispatchListReads = (
  ctx: ListReadContext,
  readable: ReadonlyArray<SupportedProject>,
): Effect.Effect<ReadonlyArray<RepositoryBatch>> => {
  const together = new Map<string, Array<SupportedProject>>();
  const separate: Array<SupportedProject> = [];
  for (const project of readable) {
    if (project.api.listChangeRequestsAcross === undefined) {
      separate.push(project);
      continue;
    }
    const key = `${project.host}\n${cursorOf(ctx, project)?.updatedBefore ?? ""}`;
    const group = together.get(key);
    if (group === undefined) together.set(key, [project]);
    else group.push(project);
  }
  const reads: Array<Effect.Effect<ReadonlyArray<RepositoryBatch>>> = separate.map((project) =>
    readListRepository(ctx, project).pipe(Effect.map((batch) => [batch])),
  );
  for (const group of together.values()) {
    for (let start = 0; start < group.length; start += REPOSITORY_SEARCH_CHUNK) {
      reads.push(readListTogether(ctx, group.slice(start, start + REPOSITORY_SEARCH_CHUNK)));
    }
  }
  return Effect.all(reads, { concurrency: REPOSITORY_CONCURRENCY }).pipe(
    Effect.map((batches) => batches.flat()),
  );
};

const finishListResult = (
  ctx: ListReadContext,
  batches: ReadonlyArray<RepositoryBatch>,
  unreadable: PullRequestListResult["errors"],
  providers: ReadonlyArray<PullRequestProviderSummary>,
) => {
  const nextCursors: Record<string, string> = {};
  for (const batch of batches) {
    if (batch.nextCursor !== null) nextCursors[batch.key] = batch.nextCursor;
  }
  return {
    viewers: ctx.viewers as PullRequestListResult["viewers"],
    providers,
    entries: batches
      .flatMap((batch) => batch.entries)
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    errors: [...unreadable, ...batches.flatMap((batch) => batch.errors)],
    truncated: batches.some((batch) => batch.truncated),
    nextCursors,
  } satisfies PullRequestListResult;
};

export type PullRequestListFilterInput = {
  readonly listWorkspaceProjects: (
    filter: PullRequestListInput,
  ) => Effect.Effect<WorkspaceProjects, PullRequestError>;
  readonly resolveViewers: (
    projects: ReadonlyArray<SupportedProject>,
    viewerRoots: WorkspaceProjects["viewerRoots"],
  ) => Effect.Effect<ReadonlyArray<ResolvedViewer>>;
  readonly requirementOf: UnavailableRequirementOf;
  readonly toPullRequestError: (
    operation: string,
  ) => (error: Parameters<typeof isProviderUnusable>[0]) => PullRequestError;
  readonly getEpoch: () => number;
  readonly seedListPreviews: (entries: ReadonlyArray<PullRequestListEntry>) => Effect.Effect<void>;
};

export const pullRequestListFilterInput = Context.Reference<PullRequestListFilterInput>(
  "@exodus/server/workspace/source-control/pull-request/core/service/PullRequestListFilter/input",
  {
    defaultValue: () => {
      throw new Error("PullRequestListFilter input missing");
    },
  },
);

export const makePullRequestListFilter = Effect.gen(function* () {
    const {
      listWorkspaceProjects,
      resolveViewers,
      requirementOf,
      toPullRequestError,
      getEpoch,
      seedListPreviews,
    } = yield* pullRequestListFilterInput;

    const listUncached = Effect.fn("PullRequestService.listUncached")(function* (
      listInput: PullRequestListInput,
    ) {
      const epochAtStart = getEpoch();
      const continuation = yield* decodeCursors(listInput.cursors);
      const {
        supported: projects,
        unimplemented,
        viewerRoots,
        refinedProjectIdsByHost,
      } = yield* listWorkspaceProjects(listInput);
      const projectCounts = new Map<string, number>();
      for (const { host } of projects) {
        projectCounts.set(host, (projectCounts.get(host) ?? 0) + 1);
      }
      const viewerResults = yield* resolveViewers(projects, viewerRoots);
      const viewers: Record<string, string> = {};
      for (const result of viewerResults) {
        if (result.viewer !== null) viewers[result.host] = result.viewer;
      }
      const providers = assembleListProviders(
        viewerResults,
        projects,
        unimplemented,
        refinedProjectIdsByHost,
        projectCounts,
        requirementOf,
      );
      const selected =
        continuation === null
          ? projects
          : projects.filter(({ cursorKey }) => continuation.has(cursorKey));
      const readable = selected.filter(({ host }) => viewers[host] !== undefined);
      const unreadable = selected
        .filter(({ host }) => viewers[host] === undefined)
        .map(({ project, repository }) => ({
          projectId: project.id,
          projectTitle: project.title,
          message: `${repository} could not be read.`,
        }));
      if (readable.length === 0) {
        return yield* emptyListResult(
          viewers,
          providers,
          unreadable,
          viewerResults,
          selected,
          toPullRequestError,
        );
      }
      const ctx: ListReadContext = {
        input: listInput,
        viewers,
        limit: listInput.limit ?? DEFAULT_REPOSITORY_LIST_LIMIT,
        continuation,
      };
      const batches = yield* dispatchListReads(ctx, readable);
      const result = finishListResult(ctx, batches, unreadable, providers);
      if ((yield* routingCredential) === null && getEpoch() === epochAtStart) {
        yield* seedListPreviews(result.entries);
      }
      return result;
    });

    const filterOptions = Effect.fn("PullRequestService.filterOptions")(function* (
      filterInput: PullRequestFilterOptionsInput,
    ) {
      const { supported } = yield* listWorkspaceProjects(filterInput);
      const repositories = [
        ...new Map(supported.map((project) => [project.cursorKey, project])).values(),
      ];
      const refOf = (project: SupportedProject) => ({
        cwd: project.project.workspaceRoot,
        repository: project.repository,
        host: project.host,
        query: filterInput.query,
      });
      const gather = <A>(
        read: (
          project: SupportedProject,
        ) => Effect.Effect<ProviderFilterOptionPage<A>, Parameters<typeof isProviderUnusable>[0]> | undefined,
      ) =>
        Effect.forEach(
          repositories,
          (project): Effect.Effect<ReadonlyArray<ProviderFilterOptionPage<A>>> => {
            const page = read(project);
            return page === undefined
              ? Effect.succeed([])
              : page.pipe(
                  Effect.map((answered) => [answered]),
                  Effect.orElseSucceed(() => []),
                );
          },
          { concurrency: REPOSITORY_CONCURRENCY },
        ).pipe(Effect.map((pages) => pages.flat()));
      if (filterInput.kind === "labels") {
        const pages = yield* gather<PullRequestLabel>((project) =>
          project.api.listRepositoryLabels?.(refOf(project)),
        );
        const { items, truncated } = rankFilterOptions(pages, {
          query: filterInput.query,
          keyOf: (label) => label.name,
          textsOf: (label) => [label.name],
        });
        return { labels: items, authors: [], references: [], truncated };
      }
      if (filterInput.kind === "references") {
        const pages = yield* gather<PullRequestReferenceCandidate>((project) =>
          project.api.searchRepositoryReferences?.({ ...refOf(project), sigil: filterInput.sigil }),
        );
        const { items, truncated } = rankFilterOptions(pages, {
          query: filterInput.query,
          keyOf: (candidate) => candidate.reference,
          textsOf: (candidate) => [String(candidate.number), candidate.title],
          hostOrder: true,
        });
        return { labels: [], authors: [], references: items, truncated };
      }
      const pages = yield* gather<PullRequestActor>((project) =>
        project.api.searchRepositoryAuthors?.(refOf(project)),
      );
      const { items, truncated } = rankFilterOptions(pages, {
        query: filterInput.query,
        keyOf: (author) => author.login,
        textsOf: (author) => [author.login, author.name],
      });
      return { labels: [], authors: items, references: [], truncated };
    });

    const listStatsUncached = Effect.fn("PullRequestService.listStatsUncached")(function* (
      statsInput: PullRequestListStatsInput,
    ) {
      if (statsInput.refs.length === 0) return { stats: [] };
      const { supported } = yield* listWorkspaceProjects({} as PullRequestListInput);
      return { stats: yield* readListStats(supported, statsInput) };
    });

    return { listUncached, filterOptions, listStatsUncached };
  });

const readListStats = (
  supported: ReadonlyArray<SupportedProject>,
  statsInput: PullRequestListStatsInput,
): Effect.Effect<ReadonlyArray<PullRequestDiffStat>> => {
  const byProject = new Map(supported.map((project) => [project.project.id, project]));
  const wanted = new Map<string, { readonly project: SupportedProject; readonly number: number }>();
  for (const ref of statsInput.refs) {
    const project = byProject.get(ref.projectId);
    if (
      project === undefined ||
      project.api.listChangeRequestStats === undefined ||
      project.repository.toLowerCase() !== ref.repository.trim().toLowerCase()
    ) {
      continue;
    }
    wanted.set(`${project.project.id} ${ref.number}`, { project, number: ref.number });
  }
  const byHost = new Map<string, Array<{ project: SupportedProject; number: number }>>();
  for (const entry of wanted.values()) {
    const held = byHost.get(entry.project.host);
    if (held === undefined) byHost.set(entry.project.host, [entry]);
    else held.push(entry);
  }
  return Effect.forEach(
    [...byHost.values()],
    (entries) => {
      const first = entries[0]!;
      const readStats = first.project.api.listChangeRequestStats;
      if (readStats === undefined) return Effect.succeed<ReadonlyArray<PullRequestDiffStat>>([]);
      const projectsByRepository = new Map(
        entries.map((entry) => [
          `${entry.project.repository.toLowerCase()} ${entry.number}`,
          entry.project,
        ]),
      );
      return readStats({
        cwd: first.project.project.workspaceRoot,
        host: first.project.host,
        changeRequests: entries.map((entry) => ({
          repository: entry.project.repository,
          number: entry.number,
        })),
      }).pipe(
        Effect.map((read) =>
          read.flatMap((stat): ReadonlyArray<PullRequestDiffStat> => {
            const project = projectsByRepository.get(
              `${stat.repository.toLowerCase()} ${stat.number}`,
            );
            return project === undefined
              ? []
              : [
                  {
                    projectId: project.project.id,
                    repository: project.repository,
                    number: stat.number,
                    additions: stat.additions,
                    deletions: stat.deletions,
                  },
                ];
          }),
        ),
        Effect.orElseSucceed((): ReadonlyArray<PullRequestDiffStat> => []),
      );
    },
    { concurrency: REPOSITORY_CONCURRENCY },
  ).pipe(Effect.map((stats) => stats.flat()));
};
