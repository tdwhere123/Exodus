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
}

export interface AgentRuntimeReadTranscriptResult {
  readonly executionLocation?: { readonly host: string; readonly cwd: string };
  readonly sessionId: string | undefined;
  readonly leafId: string | null;
  readonly activeModel?: string | undefined;
  readonly thinkingLevel?: string | undefined;
  readonly skills?: ReadonlyArray<{ readonly name: string; readonly path: string }> | undefined;
  readonly entries: ReadonlyArray<AgentRuntimeTranscriptEntry>;
}
