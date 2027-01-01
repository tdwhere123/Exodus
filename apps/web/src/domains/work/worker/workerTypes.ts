import type { ExecutionUserInputQuestion } from "@exodus/contracts/execution";

export type WorkerStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_question"
  | "waiting_resource"
  | "completed"
  | "failed"
  | "cancelled"
  | "unknown";

export interface WorkerIdentity {
  readonly title: string;
  readonly status: WorkerStatus;
  readonly dispatchedByName: string;
  readonly responsibleBotName: string;
  readonly responsibleBotPortraitSrc?: string;
  readonly modelLabel?: string | null | undefined;
  readonly workspaceCopyLabel?: string | undefined;
  readonly onOpenWorkspaceCopy?: (() => void) | undefined;
}

export interface WorkerLocation {
  readonly targetHost: string;
  readonly acceptedCwd?: string | null;
  readonly startedIn: { readonly host: string; readonly cwd: string } | null;
}

export interface WorkerStackItem extends WorkerIdentity {
  readonly id: string;
  readonly dispatcherBotId?: string | null;
  readonly onOpenWorker: () => void;
  readonly elapsedLabel?: string;
  readonly detail?: string;
  readonly quickActionLabel?: string;
  readonly onQuickAction?: () => void;
}

interface WorkerBotAnswer {
  readonly botName: string;
  readonly portraitSrc?: string;
  readonly answer: string;
}

interface WorkerUserAnswer {
  readonly id: string;
  readonly answer: string;
}

export interface WorkerDetailQuestion {
  readonly kind: "detail_question";
  readonly id: string;
  readonly questions: ReadonlyArray<ExecutionUserInputQuestion>;
  readonly title?: string;
  readonly status: "awaiting_bot" | "awaiting_user" | "bot_answered" | "answered" | "expired";
  readonly botAnswer?: WorkerBotAnswer;
  readonly userAnswers?: readonly WorkerUserAnswer[];
  readonly submitting?: boolean;
}

export interface WorkerPermissionApproval {
  readonly kind: "permission_approval";
  readonly id: string;
  readonly scope: string;
  readonly projectName?: string;
  readonly projectDecision?: { readonly access: "read" | "work"; readonly allowOnce: boolean };
  readonly decisionReceipt?: "unconfirmed" | "confirmed";
  readonly action: string;
  readonly status: "awaiting_user" | "approved" | "denied" | "expired";
  readonly submitting?: boolean;
}

export type WorkerRuntimeRequest = WorkerDetailQuestion | WorkerPermissionApproval;

export interface WorkerStep {
  readonly executionLocation?: { readonly host: string; readonly cwd: string };
  readonly id: string;
  readonly kind?: "thinking" | "read" | "edit" | "command" | "search" | "delegate";
  readonly label: string;
  readonly detail?: string;
  readonly monoOutput?: string;
  readonly status?: "running" | "done" | "error";
}

export interface WorkerResult {
  readonly summary?: string;
  /** The displayed summary is the committed current-attempt assistant message. */
  readonly canCopySuggestion?: true;
  readonly artifacts?: readonly { readonly id: string; readonly label: string }[];
}

export type WorkerReadOnlyState = "ready" | "loading" | "error" | "missing";

export interface WorkerReadOnlyBanners {
  readonly waitingResourceNotice?: string | null | undefined;
  readonly unknownOutcomeNotice?: string | null | undefined;
  readonly showCancelAction?: boolean | undefined;
  readonly actionError?: string | null | undefined;
  readonly actionStatus?: string | null | undefined;
}
