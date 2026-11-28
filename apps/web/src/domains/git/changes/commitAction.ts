import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

export interface CommitPrimaryActionInput {
  readonly stagedCount: number;
  readonly unstagedCount: number;
  readonly message: string;
  readonly amend: boolean;
  readonly hasConflicts?: boolean | undefined;
  readonly isCommitting?: boolean | undefined;
}

export type CommitPrimaryActionKind = "commit" | "stage_all_and_commit" | "amend";

export interface CommitPrimaryAction {
  readonly kind: CommitPrimaryActionKind;
  readonly label: string;
  readonly disabled: boolean;
  readonly stageAllBeforeCommit: boolean;
  readonly amend: boolean;
}

const COMMIT_LABEL = msg("Commit");
const STAGE_ALL_AND_COMMIT_LABEL = msg("Stage All & Commit");
const AMEND_COMMIT_LABEL = msg("Amend Commit");

export function resolveCommitPrimaryAction(
  input: CommitPrimaryActionInput,
  resolve: MessageResolver = m,
): CommitPrimaryAction {
  const hasMessage = input.message.trim().length > 0;
  const blocked = Boolean(input.isCommitting || input.hasConflicts);

  if (input.amend) {
    return {
      kind: "amend",
      label: resolve(AMEND_COMMIT_LABEL),
      disabled: blocked || (!hasMessage && input.stagedCount === 0),
      stageAllBeforeCommit: false,
      amend: true,
    };
  }

  if (input.stagedCount > 0) {
    return {
      kind: "commit",
      label: resolve(COMMIT_LABEL),
      disabled: blocked || !hasMessage,
      stageAllBeforeCommit: false,
      amend: false,
    };
  }

  if (input.unstagedCount > 0) {
    return {
      kind: "stage_all_and_commit",
      label: resolve(STAGE_ALL_AND_COMMIT_LABEL),
      disabled: blocked || !hasMessage,
      stageAllBeforeCommit: true,
      amend: false,
    };
  }

  return {
    kind: "commit",
    label: resolve(COMMIT_LABEL),
    disabled: true,
    stageAllBeforeCommit: false,
    amend: false,
  };
}
