import * as Effect from "effect/Effect";
import type { make } from "../api/gitHubGraphQlClient.ts";
import { LenientPullRequestList } from "./gitHubPullRequestBatches.ts";
import { toPullRequestRows } from "./gitHubPullRequestJson.ts";

export interface OpenedPullRequestInput {
  readonly cwd: string;
  readonly host: string;
  readonly repository: string;
  readonly limit: number;
  readonly after: string | null;
}

export const readOpenedPullRequestPage = Effect.fn("GitHubPullRequest.creationPage")(function* (
  client: Effect.Success<typeof make>,
  input: OpenedPullRequestInput & { readonly owner: string; readonly name: string },
) {
  const result = yield* client.execute(LenientPullRequestList, {
    owner: input.owner,
    name: input.name,
    states: ["OPEN", "CLOSED", "MERGED"],
    first: Math.max(1, Math.min(100, input.limit)),
    after: input.after,
    stacks: false,
    stats: true,
  });
  const connection = result.repository?.pullRequests;
  const page = toPullRequestRows(connection);
  if (
    !connection ||
    connection.nodes === null ||
    page.rows.length !== page.rawCount ||
    (page.hasNextPage && (page.endCursor === null || page.endCursor === input.after))
  )
    return null;
  return { items: page.rows.map(({ item }) => item), after: page.endCursor };
});
