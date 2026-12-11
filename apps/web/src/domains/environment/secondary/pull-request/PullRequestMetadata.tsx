import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { pullRequestEnvironment as pr } from "~/environments/workspace/sourceControl";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { WorkbenchQueryFeedback } from "../WorkbenchControls";
import type { PullRequestWorkbenchContext } from "./pullRequestWorkbenchModel";

export function PullRequestMetadata({
  context,
}: {
  readonly context: PullRequestWorkbenchContext;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { target, detail, canWrite, disabled, mutate } = context;
  const requestReviewers = useAtomCommand(pr.requestReviewers, { reportFailure: false });
  const setLabels = useAtomCommand(pr.setLabels, { reportFailure: false });
  const canReviewers =
    canWrite && detail.capabilities.reviewers.request && detail.viewerPermissions.requestReviewers;
  const canLabels =
    canWrite && detail.capabilities.labels === true && detail.viewerPermissions.labels === true;
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const reviewers = useEnvironmentQuery(
    detail.capabilities.reviewers.listCandidates
      ? submittedSearch && detail.capabilities.reviewers.searchCandidates
        ? pr.reviewerSearch({ ...target, input: { ...target.input, query: submittedSearch } })
        : pr.reviewerCandidates(target)
      : null,
    resolve,
  );
  const labels = useEnvironmentQuery(canLabels ? pr.labelCandidates(target) : null, resolve);

  return (
    <div className="flex flex-col gap-3">
      <section aria-label={gt("Reviewers")} className="flex flex-col gap-2">
        <h3>
          <T>Reviewers</T>
        </h3>
        <p>
          {detail.reviewers.map((reviewer) => reviewer.name ?? reviewer.login).join(", ") ||
            gt("No reviewers")}
        </p>
        {!detail.capabilities.reviewers.request && (
          <p>
            <T>This forge does not support reviewer requests.</T>
          </p>
        )}
        {detail.capabilities.reviewers.request && !detail.capabilities.reviewers.listCandidates && (
          <p>
            <T>This forge does not provide reviewer candidates.</T>
          </p>
        )}
        {detail.capabilities.reviewers.listCandidates && (
          <>
            {detail.capabilities.reviewers.searchCandidates && (
              <form
                className="flex flex-wrap gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  setSubmittedSearch(search.trim());
                }}
              >
                <Input
                  size="compact"
                  value={search}
                  onValueChange={setSearch}
                  maxLength={100}
                  aria-label={gt("Find reviewers")}
                />
                <Button size="xs" type="submit">
                  <T>Search reviewers</T>
                </Button>
              </form>
            )}
            <WorkbenchQueryFeedback query={reviewers} />
            {reviewers.isSuccess &&
              reviewers.data?.candidates.map((reviewer) => (
                <div key={`${reviewer.kind}:${reviewer.id}`} className="flex items-center gap-2">
                  <span>{reviewer.name ?? reviewer.login}</span>
                  {canReviewers && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={disabled || reviewers.isPending}
                      onClick={() =>
                        void mutate(async () => {
                          return withUiCleanup(
                            async () => {
                              return await requestReviewers({
                                ...target,
                                input: {
                                  ...target.input,
                                  reviewers: [{ id: reviewer.id, kind: reviewer.kind }],
                                  requested: !reviewer.isRequested,
                                },
                              });
                            },
                            () => {
                              reviewers.refresh();
                            },
                          );
                        })
                      }
                    >
                      {reviewer.isRequested ? <T>Remove request</T> : <T>Request review</T>}
                    </Button>
                  )}
                </div>
              ))}
            {reviewers.data?.truncated && (
              <p>
                <T>The forge returned a partial reviewer list.</T>
              </p>
            )}
          </>
        )}
      </section>
      <section aria-label={gt("Labels")} className="flex flex-col gap-2">
        <h3>
          <T>Labels</T>
        </h3>
        <p>{detail.labels.map((label) => label.name).join(", ") || gt("No labels")}</p>
        {detail.capabilities.labels !== true && (
          <p>
            <T>This forge does not support changing labels.</T>
          </p>
        )}
        {canLabels && (
          <>
            <WorkbenchQueryFeedback query={labels} />
            {labels.isSuccess &&
              labels.data?.candidates.map((label) => (
                <div key={label.name} className="flex items-center gap-2">
                  <span>{label.name}</span>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={disabled || labels.isPending}
                    onClick={() =>
                      void mutate(async () => {
                        return withUiCleanup(
                          async () => {
                            return await setLabels({
                              ...target,
                              input: {
                                ...target.input,
                                labels: [label.name],
                                applied: !label.isApplied,
                              },
                            });
                          },
                          () => {
                            labels.refresh();
                          },
                        );
                      })
                    }
                  >
                    {label.isApplied ? <T>Remove label</T> : <T>Apply label</T>}
                  </Button>
                </div>
              ))}
            {labels.data?.truncated && (
              <p>
                <T>The forge returned a partial label list.</T>
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
