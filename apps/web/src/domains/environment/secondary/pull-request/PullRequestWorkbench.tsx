import { AuthSourceControlWriteScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { PullRequestDetail, PullRequestRef } from "@exodus/contracts/workspace";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironment } from "~/environments/environments";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { useEnvironmentScope } from "~/environments/access";
import { pullRequestEnvironment as pr } from "~/environments/workspace/sourceControl";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import type { PullRequestWorkbenchChangedFile } from "../pullRequestModel";
import { useWorkbenchMutation, WorkbenchQueryFeedback } from "../WorkbenchControls";
import { PullRequestActions } from "./PullRequestActions";
import { PullRequestActivity } from "./PullRequestActivity";
import { PullRequestFiles } from "./PullRequestFiles";
import { PullRequestMetadata } from "./PullRequestMetadata";
import { PullRequestReview } from "./PullRequestReview";

type Tab = "activity" | "guide" | "review" | "files" | "manage";

function guideEntries<Entry>(entries: ReadonlyArray<Entry>) {
  return Array.from(new Map(entries.map((entry) => [JSON.stringify(entry), entry])));
}

function ReviewGuide({
  target,
  headSha,
}: {
  readonly target: { readonly environmentId: EnvironmentId; readonly input: PullRequestRef };
  readonly headSha: string | undefined;
}) {
  const resolve = useMessages();
  const gt = useGT();
  const query = useEnvironmentQuery(pr.reviewGuide(target), resolve);
  const generate = useAtomCommand(pr.generateReviewGuide, { reportFailure: false });
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const result = query.isSuccess ? query.data : null;
  const guide = result?.guide;
  const currentHead = result?.currentHeadSha ?? headSha;
  return (
    <div className="flex flex-col gap-3">
      <WorkbenchQueryFeedback query={query} />
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={generating}
        onClick={() => {
          setGenerating(true);
          setGenerateError(null);
          void generate(target).then((result) => {
            setGenerating(false);
            if (result._tag === "Failure") {
              setGenerateError(gt("Could not generate the review guide."));
              return;
            }
            query.refresh();
          });
        }}
      >
        <T>Generate review guide</T>
      </Button>
      {generateError ? <p role="alert">{generateError}</p> : null}
      {result?.run?._tag === "Running" && (
        <p role="status">
          <T>Generating review guide…</T>
        </p>
      )}
      {result?.run?._tag === "Failed" && <p role="alert">{result.run.detail}</p>}
      {guide === null && result?.run == null && (
        <p>
          <T>No review guide is available.</T>
        </p>
      )}
      {guide && currentHead !== undefined && guide.headSha !== currentHead && (
        <p role="status">
          <T>This guide describes an earlier revision.</T>
        </p>
      )}
      {guideEntries(guide?.stops ?? []).map(([key, stop]) => (
        <section key={key} className="flex flex-col gap-1">
          <h3 className="font-medium">{stop.title}</h3>
          <p className="whitespace-pre-wrap">{stop.summary}</p>
          {stop.attention && <p>{stop.attention.note}</p>}
          {guideEntries(stop.excerpts).map(([key, excerpt]) => (
            <p key={key}>
              <code>
                {excerpt.path}:{excerpt.start}–{excerpt.end}
              </code>{" "}
              {excerpt.caption}
            </p>
          ))}
          {guideEntries(stop.files).map(([key, file]) => (
            <p key={key}>
              <code>{file.path}</code> {file.note}
            </p>
          ))}
          {guideEntries(stop.notes).map(([key, note]) => (
            <p key={key}>
              <code>
                {note.path}:{note.line}
              </code>{" "}
              <strong>{note.title}</strong> {note.body}
            </p>
          ))}
          {Array.from(new Set(stop.questions)).map((question) => (
            <p key={question}>{question}</p>
          ))}
        </section>
      ))}
    </div>
  );
}

export function PullRequestWorkbench({
  environmentId,
  reference,
  detail,
  files,
  patch,
  refreshing,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly detail: PullRequestDetail;
  readonly files: ReadonlyArray<PullRequestWorkbenchChangedFile>;
  readonly patch: string | undefined;
  readonly refreshing: boolean;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [tab, setTab] = useState<Tab>("activity");
  const locale = useLocale();
  const { capabilities } = detail;
  const unsupported = [];
  if (!capabilities.comment) unsupported.push(gt("general comments"));
  if (!capabilities.review.reply) unsupported.push(gt("review thread replies"));
  if (!capabilities.review.resolve) unsupported.push(gt("resolving review threads"));
  if (!capabilities.reactions) unsupported.push(gt("reactions"));
  const target = { environmentId, input: reference };
  const connection = useEnvironment(environmentId)?.connection;
  const canWrite = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const activity = useEnvironmentQuery(tab === "activity" ? pr.activity(target) : null, resolve);
  const mutation = useWorkbenchMutation(() => {
    refresh();
    if (tab === "activity") activity.refresh();
  });
  const context = {
    target,
    detail,
    canWrite,
    disabled: refreshing || mutation.pending || connection?.phase !== "connected",
    mutate: mutation.run,
  };

  return (
    <section
      data-slot="pr-workbench"
      aria-label={gt("Pull request workbench")}
      aria-busy={mutation.pending}
    >
      <SegmentedControl<Tab>
        variant="text"
        ariaLabel={gt("Pull request workbench")}
        value={tab}
        onValueChange={setTab}
        items={[
          { id: "activity", label: <T>Activity</T> },
          { id: "guide", label: <T>Guide</T> },
          { id: "review", label: gt("Review", { $context: "Pull request review tab" }) },
          { id: "files", label: <T>Files</T> },
          { id: "manage", label: <T>Manage</T> },
        ]}
      />
      {mutation.error && (
        <p data-slot="sc-action-error" role="alert">
          {mutation.error}
        </p>
      )}
      {tab === "activity" && (
        <>
          <WorkbenchQueryFeedback query={activity} />
          {activity.isSuccess && activity.data && (
            <PullRequestActivity
              activity={activity.data}
              readVersion={activity.dataUpdatedAt}
              context={{ ...context, disabled: context.disabled || activity.isPending }}
            />
          )}
          {unsupported.length > 0 && (
            <p data-slot="pr-capability-notes">
              {gt("This forge does not support {features}.", {
                features: new Intl.ListFormat(locale).format(unsupported),
              })}
            </p>
          )}
        </>
      )}
      {tab === "guide" && <ReviewGuide target={target} headSha={detail.headSha} />}
      {tab === "review" && (
        <PullRequestReview key={detail.headSha} context={context} patch={patch} />
      )}
      {tab === "files" && (
        <>
          <ChangeBreakdown target={target} />
          <PullRequestFiles key={detail.headSha} context={context} files={files} />
        </>
      )}
      {tab === "manage" && (
        <>
          <PullRequestActions context={context} />
          <PullRequestMetadata context={context} />
        </>
      )}
    </section>
  );
}

function ChangeBreakdown({
  target,
}: {
  readonly target: { readonly environmentId: EnvironmentId; readonly input: PullRequestRef };
}) {
  const resolve = useMessages();
  const query = useEnvironmentQuery(pr.changeBreakdown(target), resolve);
  const breakdown = query.data;
  if (!query.isSuccess || breakdown === null) return <WorkbenchQueryFeedback query={query} />;
  const rows = [
    ["code", breakdown.code],
    ["tests", breakdown.tests],
    ["mocks", breakdown.mocks],
    ["generated", breakdown.generated],
    ["docs", breakdown.docs],
  ] as const;
  return (
    <ul data-slot="pr-change-breakdown" className="flex flex-wrap gap-3 text-xs">
      {rows.map(([label, count]) => (
        <li key={label}>
          {label} +{count.additions} −{count.deletions}
        </li>
      ))}
    </ul>
  );
}
