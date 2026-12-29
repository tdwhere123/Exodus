export interface AgentRuntimeTranscriptEntry {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly timestamp?: string | undefined;
  readonly role?: string | undefined;
  readonly summary?: string | undefined;
}

export interface AgentRuntimeReadTranscriptInput {
  readonly sinceEntryId?: string | undefined;
  readonly includeSkills?: boolean | undefined;
  /** Defaults to true. False skips history, including any sinceEntryId request. */
  readonly includeEntries?: boolean | undefined;
}

export interface AgentRuntimeReadTranscriptResult {
  readonly executionLocation?: { readonly host: string; readonly cwd: string };
  readonly sessionId: string | undefined;
  /** Undefined when history was not read; null means a read found no leaf. */
  readonly leafId: string | null | undefined;
  readonly activeModel?: string | undefined;
  readonly thinkingLevel?: string | undefined;
  readonly skills?: ReadonlyArray<{ readonly name: string; readonly path: string }> | undefined;
  /** Undefined when history was not read; [] means a valid empty read. */
  readonly entries: ReadonlyArray<AgentRuntimeTranscriptEntry> | undefined;
}
