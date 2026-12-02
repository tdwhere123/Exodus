import {
  type PullRequestActor,
  type PullRequestFilterOptionsInput,
  type PullRequestLabel,
  type PullRequestListEntry,
  type PullRequestListInput,
  type PullRequestListStatsInput,
  type PullRequestReferenceCandidate,
} from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import {
  type ProviderFilterOptionPage,
} from "@exodus/source-control-core/server/PullRequestProvider";
import {
  DEFAULT_REPOSITORY_LIST_LIMIT,
  REPOSITORY_CONCURRENCY,
  isProviderUnusable,
} from "./PullRequestServiceShared.ts";
import type { ResolvedViewer } from "./PullRequestViewer.ts";
import {
  type PullRequestError,
  type SupportedProject,
  type UnavailableRequirementOf,
  type WorkspaceProjects,
  routingCredential,
} from "../pullRequestTypes.ts";
import {
  assembleListProviders,
  decodeCursors,
  dispatchListReads,
  emptyListResult,
  finishListResult,
  readListStats,
  type ListReadContext,
} from "./PullRequestListRead.ts";

const FILTER_OPTIONS_LIMIT = 100;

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
