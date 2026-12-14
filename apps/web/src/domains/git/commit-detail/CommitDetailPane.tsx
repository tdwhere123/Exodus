import { T, useGT, useLocale } from "gt-react";
import { useState } from "react";
import { DiffSurface } from "../diff-surface/DiffSurface";
import { DiffStats } from "../diff-surface/DiffStats";
import { DiffFileList } from "../diff-surface/DiffFileList";
import type { DiffSurfaceAppearance, DiffSurfaceFile } from "../diff-surface/diffSurfaceTypes";
import {
  Check,
  ChatCircle,
  Copy,
  DotsThree,
  GitBranch,
  GitCommit,
  GitFork,
  Globe,
  Tag,
  List,
  TreeStructure,
  X,
} from "~/ui/icons";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import { Button } from "~/ui/primitives/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type { GitCommitDetail, GitCommitSummary } from "../workbench/gitWorkbenchTypes";
import { parseCommitBodyBlocks } from "./commitFileTree";
import "./commit-detail.css";

export interface CommitDetailPaneProps {
  readonly detail: GitCommitDetail;
  readonly fileDetailsAvailable?: boolean;
  readonly onClose: () => void;
  readonly onCopySha?: ((commit: GitCommitSummary) => void | Promise<void>) | undefined;
  readonly onCreateBranch?: ((commit: GitCommitSummary) => void) | undefined;
  readonly onCherryPick?: ((commit: GitCommitSummary) => void) | undefined;
  readonly onCheckoutCommit?: ((commit: GitCommitSummary) => void) | undefined;
  readonly onCopyPath?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly onOpenFile?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly onBringToConversation?: ((filePath: string) => void) | undefined;
  readonly onBringCommitToConversation?: ((commitSha: string) => void) | undefined;
  readonly appearance?: DiffSurfaceAppearance | undefined;
}

type CommitActions = Pick<
  CommitDetailPaneProps,
  "onCreateBranch" | "onCherryPick" | "onCheckoutCommit"
>;

function CommitActionsMenu({
  commit,
  onCreateBranch,
  onCherryPick,
  onCheckoutCommit,
}: CommitActions & { commit: GitCommitSummary }) {
  const gt = useGT();
  if (!onCreateBranch && !onCherryPick && !onCheckoutCommit) return null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            data-slot="commit-detail-icon-btn"
            aria-label={gt("Commit actions")}
          />
        }
      >
        <DotsThree size={14} weight="regular" aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="end" sideOffset={4}>
        {onCreateBranch ? (
          <MenuItem onClick={() => onCreateBranch(commit)}>
            <GitBranch size={14} aria-hidden="true" />
            <T>Create branch</T>
          </MenuItem>
        ) : null}
        {onCherryPick ? (
          <MenuItem onClick={() => onCherryPick(commit)}>
            <GitCommit size={14} aria-hidden="true" />
            <T>Cherry-pick</T>
          </MenuItem>
        ) : null}
        {onCheckoutCommit ? (
          <MenuItem onClick={() => onCheckoutCommit(commit)}>
            <GitFork size={14} aria-hidden="true" />
            <T>Checkout</T>
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function formatCommitTimestamp(timestamp: string, locale: string) {
  if (!/^\d{4}-\d{2}-\d{2}T/i.test(timestamp)) return timestamp;
  const instant = Date.parse(timestamp);
  if (Number.isNaN(instant)) return timestamp;
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(instant);
}

function CommitHash({
  commit,
  onCopySha,
}: Pick<CommitDetailPaneProps, "onCopySha"> & { commit: GitCommitSummary }) {
  const gt = useGT();
  const [copyState, setCopyState] = useState<"idle" | "pending" | "copied" | "failed">("idle");
  const justCopied = copyState === "copied";
  const handleCopySha = async () => {
    setCopyState("pending");
    try {
      if (onCopySha) await onCopySha(commit);
      else await navigator.clipboard.writeText(commit.hash);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };
  return (
    <span data-slot="commit-detail-hash">
      <button
        type="button"
        data-slot="commit-detail-inline-copy"
        aria-label={justCopied ? gt("SHA copied") : gt("Copy full SHA")}
        disabled={copyState === "pending"}
        onClick={handleCopySha}
      >
        <code>{commit.shortHash}</code>
        {justCopied ? (
          <Check size={12} aria-hidden="true" />
        ) : (
          <Copy size={12} aria-hidden="true" />
        )}
      </button>
      {copyState === "failed" && (
        <span role="alert">
          <T>Could not copy SHA.</T>
        </span>
      )}
    </span>
  );
}

function CommitMessage({ commit }: { commit: GitCommitSummary }) {
  const locale = useLocale();
  const bodyBlocks = parseCommitBodyBlocks(commit.body);
  return (
    <div data-slot="commit-detail-meta">
      <h3 data-slot="commit-detail-subject">{commit.subject}</h3>
      {Boolean(commit.refs?.length) && (
        <div data-slot="commit-detail-refs">
          {commit.refs?.map((ref) => (
            <span key={`${ref.kind}:${ref.name}`} data-kind={ref.kind}>
              {ref.kind === "tag" ? (
                <Tag size={12} aria-hidden />
              ) : ref.kind === "remote" ? (
                <Globe size={12} aria-hidden />
              ) : (
                <GitBranch size={12} aria-hidden />
              )}
              <span>
                {ref.kind === "head" && ref.name !== "HEAD" && <code>HEAD → </code>}
                {ref.name}
              </span>
            </span>
          ))}
        </div>
      )}
      {commit.parents.length > 1 && (
        <div data-slot="commit-detail-parents">
          <T>Merge commit</T>
          {commit.parents.map((sha) => (
            <code key={sha}>{sha.slice(0, 7)}</code>
          ))}
        </div>
      )}

      {bodyBlocks.length > 0 ? (
        <div data-slot="commit-detail-body">
          {bodyBlocks.map((block) =>
            block.kind === "list" ? (
              <ul key={block.id} data-slot="commit-detail-bullets">
                {block.items.map((item) => (
                  <li key={item.id}>{item.text}</li>
                ))}
              </ul>
            ) : (
              <p key={block.id} data-slot="commit-detail-paragraph">
                {block.text}
              </p>
            ),
          )}
        </div>
      ) : null}

      <div data-slot="commit-detail-footer">
        <span data-slot="commit-detail-author">{commit.authorName}</span>
        <time data-slot="commit-detail-time" className="tabular-nums">
          {formatCommitTimestamp(commit.timestamp, locale)}
        </time>
      </div>
    </div>
  );
}

function CommitFiles({
  detail,
  fileDetailsAvailable = true,
  onBringToConversation,
  appearance,
  onOpenFile,
  onCopyPath,
}: Omit<CommitDetailPaneProps, "onClose">) {
  const gt = useGT();
  const { files, loading, error } = detail;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tree, setTree] = useState(false);
  const file = files.find((entry) => entry.id === selectedId) ?? files[0];
  const toggleLabel = tree ? gt("Switch to flat file list") : gt("Switch to file tree");
  return (
    <>
      {files.length > 1 && (
        <>
          <div data-slot="commit-files-bar">
            <span data-slot="commit-files-summary">
              <span data-slot="commit-files-count">
                {gt("{count, plural, =1 {# file} other {# files}}", { count: files.length })}
              </span>
              <DiffStats
                additions={files.reduce((sum, entry) => sum + entry.additions, 0)}
                deletions={files.reduce((sum, entry) => sum + entry.deletions, 0)}
              />
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-slot="commit-detail-icon-btn"
                    aria-label={toggleLabel}
                    onClick={() => setTree(!tree)}
                  />
                }
              >
                {tree ? (
                  <List size={13} aria-hidden="true" />
                ) : (
                  <TreeStructure size={13} aria-hidden="true" />
                )}
              </TooltipTrigger>
              <TooltipPopup>{toggleLabel}</TooltipPopup>
            </Tooltip>
          </div>
          <DiffFileList
            files={files}
            tree={tree}
            selectedId={file?.id ?? null}
            onSelect={setSelectedId}
          />
        </>
      )}
      <div data-slot="commit-detail-diff">
        <DiffSurface
          files={file ? [file] : []}
          navigation="none"
          appearance={appearance}
          loading={loading}
          error={error}
          onCopyPath={onCopyPath}
          onOpenFile={onOpenFile}
          onBringToConversation={onBringToConversation}
          fileReferenceMenuLabel={gt("Reference this file's changes")}
          emptyTitle={
            fileDetailsAvailable ? (
              <T>No file changes in this commit</T>
            ) : (
              <T>File changes unavailable</T>
            )
          }
        />
      </div>
    </>
  );
}

export function CommitDetailPane({
  detail,
  onClose,
  onCopySha,
  onCreateBranch,
  onCherryPick,
  onCheckoutCommit,
  onBringCommitToConversation,
  ...fileActions
}: CommitDetailPaneProps) {
  const gt = useGT();
  return (
    <aside data-slot="commit-detail-pane" aria-label={gt("Commit details")}>
      <div data-slot="commit-detail-header">
        <CommitHash key={detail.commit.hash} commit={detail.commit} onCopySha={onCopySha} />
        <div data-slot="commit-detail-header-actions">
          {onBringCommitToConversation && (
            <Button
              size="micro"
              variant="secondary"
              onClick={() => onBringCommitToConversation(detail.commit.hash)}
            >
              <ChatCircle size={13} aria-hidden />
              <T>Reference entire commit</T>
            </Button>
          )}
          <CommitActionsMenu
            commit={detail.commit}
            onCreateBranch={onCreateBranch}
            onCheckoutCommit={onCheckoutCommit}
            onCherryPick={onCherryPick}
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-slot="commit-detail-close"
                  aria-label={gt("Close commit details")}
                  onClick={onClose}
                />
              }
            >
              <X size={13} aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup>{gt("Close")}</TooltipPopup>
          </Tooltip>
        </div>
      </div>
      <div data-slot="commit-detail-scroll">
        <CommitMessage commit={detail.commit} />
        <CommitFiles key={detail.commit.hash} detail={detail} {...fileActions} />
      </div>
    </aside>
  );
}
