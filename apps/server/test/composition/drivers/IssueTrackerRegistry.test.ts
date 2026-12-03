import { IssueTrackerKind } from "@exodus/contracts/workspace";
import type {
  IssueTrackerApi,
  StandaloneIssueTrackerApi,
} from "@exodus/source-control-core/server/IssueTracker";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as IssueTrackerRegistry from "../../../src/composition/drivers/IssueTrackerRegistry.ts";

function fakeGitHostTracker(kind: IssueTrackerKind): IssueTrackerApi {
  return { kind } as unknown as IssueTrackerApi;
}

function fakeStandaloneTracker(kind: IssueTrackerKind, host: string): StandaloneIssueTrackerApi {
  return {
    kind,
    standalone: {
      tracker: kind,
      displayName: kind,
      host,
      scopeNoun: "team",
      credential: { label: "API key", helpUrl: null },
    },
  } as unknown as StandaloneIssueTrackerApi;
}

describe("IssueTrackerRegistry.fromTrackers", () => {
  it("indexes registered trackers by kind and exposes standalone trackers in order", () => {
    const githubKind = IssueTrackerKind.make("github");
    const linearKind = IssueTrackerKind.make("linear");
    const jiraKind = IssueTrackerKind.make("jira");
    const github = fakeGitHostTracker(githubKind);
    const linear = fakeStandaloneTracker(linearKind, "linear.app");
    const jira = fakeStandaloneTracker(jiraKind, "issues.example.test");

    const registry = IssueTrackerRegistry.fromTrackers([github, linear, jira]);

    expect(Effect.runSync(registry.get(githubKind))).toBe(github);
    expect(Effect.runSync(registry.get(linearKind))).toBe(linear);
    expect(Effect.runSync(registry.get(IssueTrackerKind.make("gitlab")))).toBeNull();
    expect(registry.kinds).toEqual([githubKind, linearKind, jiraKind]);
    expect(registry.standalone).toEqual([linear, jira]);
  });

  it("rejects duplicate issue tracker kinds fail-fast", () => {
    const githubKind = IssueTrackerKind.make("github");
    const linearKind = IssueTrackerKind.make("linear");

    expect(() =>
      IssueTrackerRegistry.fromTrackers([
        fakeGitHostTracker(githubKind),
        fakeGitHostTracker(githubKind),
      ]),
    ).toThrow(/registered more than once/);

    expect(() =>
      IssueTrackerRegistry.fromTrackers([
        fakeGitHostTracker(linearKind),
        fakeStandaloneTracker(linearKind, "linear.app"),
      ]),
    ).toThrow(/registered more than once/);
  });
});
