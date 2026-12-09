import type { IssueTrackerKind } from "@exodus/contracts/workspace";
import { linearIssueTrackerDefinition } from "@exodus/issue-tracker-linear/shared/issueUrl";

export interface ParsedStandaloneIssueUrl {
  readonly host: string;
  readonly workspace: string;
  readonly scope: string;
  readonly key: string;
}

export interface StandaloneIssueTrackerDefinition {
  readonly kind: IssueTrackerKind;
  readonly host: string;
  readonly displayName: string;
  readonly parseIssueUrl: (url: URL) => ParsedStandaloneIssueUrl | null;
}

export interface ParsedStandaloneIssueLink {
  readonly tracker: IssueTrackerKind;
  readonly link: ParsedStandaloneIssueUrl;
}

export interface StandaloneIssueTrackerDefinitionRegistry {
  readonly definitions: ReadonlyArray<StandaloneIssueTrackerDefinition>;
  readonly find: (kind: string) => StandaloneIssueTrackerDefinition | undefined;
  readonly mayContainIssueUrl: (text: string) => boolean;
  readonly parseIssueUrl: (url: string) => ParsedStandaloneIssueLink | null;
}

export function makeStandaloneIssueTrackerDefinitionRegistry(
  definitions: ReadonlyArray<StandaloneIssueTrackerDefinition>,
): StandaloneIssueTrackerDefinitionRegistry {
  const byKind = new Map<string, StandaloneIssueTrackerDefinition>();
  for (const definition of definitions) {
    if (byKind.has(definition.kind)) {
      throw new Error(`Standalone issue tracker '${definition.kind}' is defined more than once.`);
    }
    byKind.set(definition.kind, definition);
  }

  return {
    definitions,
    find: (kind) => byKind.get(kind),
    mayContainIssueUrl: (text) =>
      definitions.some((definition) => text.includes(`${definition.host}/`)),
    parseIssueUrl: (value) => {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        return null;
      }
      for (const definition of definitions) {
        const link = definition.parseIssueUrl(url);
        if (link !== null) return { tracker: definition.kind, link };
      }
      return null;
    },
  };
}

export const builtInStandaloneIssueTrackerDefinitions =
  makeStandaloneIssueTrackerDefinitionRegistry([
    { ...linearIssueTrackerDefinition, displayName: "Linear" },
  ]);
