import type {
  PullRequestReviewCommentDraft,
  PullRequestReviewPosition,
  PullRequestReviewVerdict,
} from "@exodus/contracts/workspace";
import { parsePatchFiles } from "@pierre/diffs";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { pullRequestEnvironment as pr } from "~/environments/workspace/sourceControl";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import type { PullRequestWorkbenchContext } from "./pullRequestWorkbenchModel";

function positionInPatch(
  file: ReturnType<typeof parsePatchFiles>[number]["files"][number],
  side: "left" | "right",
  line: number,
): PullRequestReviewPosition | null {
  for (const hunk of file.hunks) {
    let old = hunk.deletionStart;
    let next = hunk.additionStart;
    for (const block of hunk.hunkContent) {
      const removed = block.type === "context" ? block.lines : block.deletions;
      const added = block.type === "context" ? block.lines : block.additions;
      const offset = line - (side === "left" ? old : next);
      if (offset >= 0 && offset < (side === "left" ? removed : added)) {
        if (block.type === "context")
          return { kind: "context", oldLine: old + offset, newLine: next + offset, side };
        return side === "left"
          ? { kind: "deleted", oldLine: line }
          : { kind: "added", newLine: line };
      }
      old += removed;
      next += added;
    }
  }
  return null;
}

function InlineCommentDraft({
  patch,
  disabled,
  onAdd,
}: {
  readonly patch: string;
  readonly disabled: boolean;
  readonly onAdd: (comment: PullRequestReviewCommentDraft) => void;
}) {
  const gt = useGT();
  const [path, setPath] = useState("");
  const [side, setSide] = useState<"left" | "right">("right");
  const [line, setLine] = useState("");
  const [body, setBody] = useState("");
  const [invalid, setInvalid] = useState(false);
  const files = parsePatchFiles(patch)
    .flatMap((entry) => entry.files)
    .filter((file) => file.hunks.length > 0);
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend>
        <T>Inline comment</T>
      </legend>
      <label className="flex flex-wrap items-center gap-2">
        <T>Changed file</T>
        <select
          data-slot="issue-create-scope-select"
          value={path}
          onChange={(event) => setPath(event.currentTarget.value)}
        >
          <option value="">{gt("Select a file")}</option>
          {files.map((file) => (
            <option key={file.name} value={file.name}>
              {file.name}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <select
          data-slot="issue-create-scope-select"
          aria-label={gt("Diff side")}
          value={side}
          onChange={(event) => setSide(event.currentTarget.value === "left" ? "left" : "right")}
        >
          <option value="right">{gt("New file")}</option>
          <option value="left">{gt("Original file")}</option>
        </select>
        <Input
          type="number"
          min={1}
          step={1}
          value={line}
          onValueChange={setLine}
          aria-label={gt("Diff line number")}
        />
      </div>
      <textarea
        data-slot="issue-composer-textarea"
        rows={2}
        aria-label={gt("Inline comment")}
        value={body}
        maxLength={65_536}
        onChange={(event) => setBody(event.currentTarget.value)}
      />
      {invalid && (
        <p role="alert">
          <T>Choose a line shown on that side of the diff.</T>
        </p>
      )}
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={!path || !line || !body.trim()}
        onClick={() => {
          const file = files.find((candidate) => candidate.name === path);
          const number = Number(line);
          const position =
            file && Number.isSafeInteger(number) && number > 0
              ? positionInPatch(file, side, number)
              : null;
          if (!file || position === null) {
            setInvalid(true);
            return;
          }
          onAdd({
            path,
            ...(file.prevName === undefined ? {} : { oldPath: file.prevName }),
            position,
            body,
          });
          setInvalid(false);
          setBody("");
        }}
      >
        <T>Add to review</T>
      </Button>
    </fieldset>
  );
}

export function PullRequestReview({
  context,
  patch,
}: {
  readonly context: PullRequestWorkbenchContext;
  readonly patch: string | undefined;
}) {
  const gt = useGT();
  const submit = useAtomCommand(pr.submitReview, { reportFailure: false });
  const [selectedVerdict, setSelectedVerdict] = useState<PullRequestReviewVerdict>("comment");
  const [body, setBody] = useState("");
  const nextDraftId = useRef(0);
  const [comments, setComments] = useState<
    ReadonlyArray<{
      readonly id: number;
      readonly comment: PullRequestReviewCommentDraft;
    }>
  >([]);
  const { target, detail, canWrite, disabled, mutate } = context;
  const verdicts = detail.capabilities.review.verdicts.filter((verdict) =>
    detail.viewerPermissions.verdicts.includes(verdict),
  );
  const verdict = verdicts.includes(selectedVerdict) ? selectedVerdict : verdicts[0];
  const labels = {
    comment: gt("Comment"),
    approve: gt("Approve"),
    "request-changes": gt("Request changes"),
  };
  const canCommentInline =
    detail.capabilities.review.inlineComment &&
    detail.viewerPermissions.comment &&
    detail.headSha !== undefined;
  if (detail.capabilities.review.verdicts.length === 0)
    return (
      <p>
        <T>This forge does not support review submission.</T>
      </p>
    );
  if (!canWrite || verdict === undefined)
    return (
      <p>
        <T>This account cannot submit a review.</T>
      </p>
    );

  const canSubmit =
    !disabled &&
    (verdict === "approve" || body.trim() || comments.length > 0) &&
    (comments.length === 0 || (canCommentInline && patch !== undefined));
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!canSubmit) return;
        if (
          await mutate(() =>
            submit({
              ...target,
              input: {
                ...target.input,
                verdict,
                body,
                comments: comments.map((draft) => draft.comment),
                ...(detail.headSha === undefined ? {} : { expectedHeadSha: detail.headSha }),
              },
            }),
          )
        ) {
          setBody("");
          setComments([]);
        }
      }}
    >
      <label className="flex flex-wrap items-center gap-2">
        <T>Review verdict</T>
        <select
          data-slot="issue-create-scope-select"
          value={verdict}
          disabled={disabled}
          onChange={(event) => {
            const next = verdicts.find((value) => value === event.currentTarget.value);
            if (next !== undefined) setSelectedVerdict(next);
          }}
        >
          {verdicts.map((value) => (
            <option key={value} value={value}>
              {labels[value]}
            </option>
          ))}
        </select>
      </label>
      <textarea
        data-slot="issue-composer-textarea"
        aria-label={gt("Review summary")}
        rows={3}
        value={body}
        maxLength={65_536}
        onChange={(event) => setBody(event.currentTarget.value)}
        disabled={disabled}
      />
      {!detail.capabilities.review.inlineComment && (
        <p>
          <T>This forge does not support inline comments.</T>
        </p>
      )}
      {canCommentInline && patch && (
        <InlineCommentDraft
          patch={patch}
          disabled={disabled}
          onAdd={(comment) => {
            const id = nextDraftId.current++;
            setComments((current) => [...current, { id, comment }]);
          }}
        />
      )}
      {comments.map(({ id, comment }) => (
        <div key={id} data-slot="issue-comment-card">
          <strong>{comment.path}</strong>
          <p className="whitespace-pre-wrap">{comment.body}</p>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => setComments((current) => current.filter((draft) => draft.id !== id))}
          >
            <T>Remove draft</T>
          </Button>
        </div>
      ))}
      <Button type="submit" size="xs" disabled={!canSubmit}>
        <T>Submit review</T>
      </Button>
    </form>
  );
}
