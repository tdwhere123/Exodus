import { msg } from "gt-i18n";
import { asRecord } from "./callData.ts";
import type { ToolSummaryFormatters } from "./callData.ts";

/** One PR per single call; a batch counts what its result reports. Null when a count was lost. */
function pullRequestCount(
  calls: ReadonlyArray<{
    readonly input: Record<string, unknown> | undefined;
    readonly output: Record<string, unknown> | undefined;
  }>,
  countKey: "linkedCount" | "unlinkedCount",
): number | null {
  let count = 0;
  for (const call of calls) {
    const reported = call.output?.[countKey];
    if (typeof reported === "number") count += reported;
    else if (call.input?.url !== undefined || call.input?.number !== undefined) count += 1;
    // A batch result too large to compact loses its count, so the label drops the number.
    else return null;
  }
  return count;
}

export const sourceControlSummaries = {
  "watch-pr": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Watching {count} pull request} other {Watching {count} pull requests}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to watch {count} pull request} other {Tried to watch {count} pull requests}}",
            { count },
          ),
        );
  },
  "unwatch-pr": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Stopped watching {count} pull request} other {Stopped watching {count} pull requests}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to stop watching {count} pull request} other {Tried to stop watching {count} pull requests}}",
            { count },
          ),
        );
  },
  "read-pr-guide": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Read {count} review guide} other {Read {count} review guides}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to read {count} review guide} other {Tried to read {count} review guides}}",
            { count },
          ),
        );
  },
  "list-issues": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Listed issues {count} time} other {Listed issues {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to list issues {count} time} other {Tried to list issues {count} times}}",
            { count },
          ),
        );
  },
  "read-issue": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg("{count, plural, one {Read {count} issue} other {Read {count} issues}}", { count }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to read {count} issue} other {Tried to read {count} issues}}",
            { count },
          ),
        );
  },
  "create-issue": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg("{count, plural, one {Filed {count} issue} other {Filed {count} issues}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to file {count} issue} other {Tried to file {count} issues}}",
            { count },
          ),
        );
  },
  "comment-issue": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Commented on {count} issue} other {Commented on {count} issues}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to comment on {count} issue} other {Tried to comment on {count} issues}}",
            { count },
          ),
        );
  },
  "set-issue-state": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Changed the state of {count} issue} other {Changed the state of {count} issues}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to change the state of {count} issue} other {Tried to change the state of {count} issues}}",
            { count },
          ),
        );
  },
  "link-issue": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg("{count, plural, one {Linked {count} issue} other {Linked {count} issues}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to link {count} issue} other {Tried to link {count} issues}}",
            { count },
          ),
        );
  },
  "unlink-issue": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg("{count, plural, one {Unlinked {count} issue} other {Unlinked {count} issues}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to unlink {count} issue} other {Tried to unlink {count} issues}}",
            { count },
          ),
        );
  },
  "list-thread-issues": ({ selected, done, resolve }) => {
    const count = selected.length;
    if (count === 1) {
      return done
        ? resolve(msg("Checked linked issues"))
        : resolve(msg("Tried to check linked issues"));
    } else {
      return done
        ? resolve(
            msg(
              "{count, plural, one {Checked linked issues {count} time} other {Checked linked issues {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {Tried to check linked issues {count} time} other {Tried to check linked issues {count} times}}",
              { count },
            ),
          );
    }
  },
  "link-pr": ({ selected, done, resolve }) => {
    const count = pullRequestCount(selected, "linkedCount");
    if (count === null) {
      return done
        ? resolve(msg("Linked pull requests"))
        : resolve(msg("Tried to link pull requests"));
    } else {
      return done
        ? resolve(
            msg(
              "{count, plural, one {Linked {count} pull request} other {Linked {count} pull requests}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {Tried to link {count} pull request} other {Tried to link {count} pull requests}}",
              { count },
            ),
          );
    }
  },
  "unlink-pr": ({ selected, done, resolve }) => {
    const count = pullRequestCount(selected, "unlinkedCount");
    if (count === null) {
      return done
        ? resolve(msg("Unlinked pull requests"))
        : resolve(msg("Tried to unlink pull requests"));
    } else {
      return done
        ? resolve(
            msg(
              "{count, plural, one {Unlinked {count} pull request} other {Unlinked {count} pull requests}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {Tried to unlink {count} pull request} other {Tried to unlink {count} pull requests}}",
              { count },
            ),
          );
    }
  },
  "list-prs": ({ selected, done, resolve }) => {
    const count = selected.length;
    if (count === 1) {
      return done
        ? resolve(msg("Checked linked pull requests"))
        : resolve(msg("Tried to check linked pull requests"));
    } else {
      return done
        ? resolve(
            msg(
              "{count, plural, one {Checked linked pull requests {count} time} other {Checked linked pull requests {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {Tried to check linked pull requests {count} time} other {Tried to check linked pull requests {count} times}}",
              { count },
            ),
          );
    }
  },
  "write-pr-guides": ({ selected, done, resolve }) => {
    // One call writes many guides, and reports a refusal per guide rather than failing.
    const outcomes = selected.flatMap((call) =>
      Array.isArray(call.output?.guides)
        ? call.output.guides.map((guide) => asRecord(guide)?.outcome)
        : [],
    );
    const started = outcomes.filter((outcome) => outcome !== "failed").length;
    const failed = outcomes.length - started;
    let label: string;
    if (outcomes.length === 0) {
      const count = selected.length;
      label =
        count === 1
          ? done
            ? resolve(msg("Started writing review guides"))
            : resolve(msg("Tried to start writing review guides"))
          : done
            ? resolve(
                msg(
                  "{count, plural, one {Started writing review guides {count} time} other {Started writing review guides {count} times}}",
                  { count },
                ),
              )
            : resolve(
                msg(
                  "{count, plural, one {Tried to start writing review guides {count} time} other {Tried to start writing review guides {count} times}}",
                  { count },
                ),
              );
    } else if (started === 0) {
      label = resolve(
        msg(
          "{failed, plural, one {Could not start {failed} review guide} other {Could not start {failed} review guides}}",
          { failed },
        ),
      );
    } else if (failed > 0) {
      label = done
        ? resolve(
            msg(
              "{started, plural, one {Started {started} review guide, {failed} failed} other {Started {started} review guides, {failed} failed}}",
              { started, failed },
            ),
          )
        : resolve(
            msg(
              "{started, plural, one {Tried to start {started} review guide, {failed} failed} other {Tried to start {started} review guides, {failed} failed}}",
              { started, failed },
            ),
          );
    } else {
      label = done
        ? resolve(
            msg(
              "{started, plural, one {Started {started} review guide} other {Started {started} review guides}}",
              { started },
            ),
          )
        : resolve(
            msg(
              "{started, plural, one {Tried to start {started} review guide} other {Tried to start {started} review guides}}",
              { started },
            ),
          );
    }
    return { label, failedCount: failed };
  },
  "read-pr": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Read {count} pull request} other {Read {count} pull requests}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to read {count} pull request} other {Tried to read {count} pull requests}}",
            { count },
          ),
        );
  },
  "list-repo-prs": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Listed pull requests {count} time} other {Listed pull requests {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to list pull requests {count} time} other {Tried to list pull requests {count} times}}",
            { count },
          ),
        );
  },
  "create-pr": ({ selected, done, resolve }) => {
    // An open PR for the branch is returned rather than duplicated.
    const existing = selected.filter((call) => call.output?.created === false).length;
    const opened = selected.length - existing;
    return !done
      ? resolve(
          msg(
            "{count, plural, one {Tried to open {count} pull request} other {Tried to open {count} pull requests}}",
            { count: selected.length },
          ),
        )
      : opened === 0
        ? resolve(
            msg(
              "{count, plural, one {Found {count} open pull request} other {Found {count} open pull requests}}",
              { count: existing },
            ),
          )
        : existing === 0
          ? resolve(
              msg(
                "{count, plural, one {Opened {count} pull request} other {Opened {count} pull requests}}",
                { count: opened },
              ),
            )
          : resolve(
              msg(
                "{opened, plural, one {Opened {opened} pull request, found {existing} open} other {Opened {opened} pull requests, found {existing} open}}",
                { opened, existing },
              ),
            );
  },
  "update-pr": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Updated {count} pull request} other {Updated {count} pull requests}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to update {count} pull request} other {Tried to update {count} pull requests}}",
            { count },
          ),
        );
  },
  "respond-pr": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Responded on pull requests {count} time} other {Responded on pull requests {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to respond on pull requests {count} time} other {Tried to respond on pull requests {count} times}}",
            { count },
          ),
        );
  },
  "merge-pr": ({ selected, done, resolve }) => {
    // Auto-merge and merge queues leave the PR open until it lands.
    const queued = selected.filter((call) =>
      call.output?.state === undefined ? call.input?.auto === true : call.output.state !== "merged",
    ).length;
    const merged = selected.length - queued;
    return !done
      ? resolve(
          msg(
            "{count, plural, one {Tried to merge {count} pull request} other {Tried to merge {count} pull requests}}",
            { count: selected.length },
          ),
        )
      : merged === 0
        ? resolve(
            msg(
              "{count, plural, one {Queued {count} pull request to merge} other {Queued {count} pull requests to merge}}",
              { count: queued },
            ),
          )
        : queued === 0
          ? resolve(
              msg(
                "{count, plural, one {Merged {count} pull request} other {Merged {count} pull requests}}",
                { count: merged },
              ),
            )
          : resolve(
              msg(
                "{merged, plural, one {Merged {merged} pull request, queued {queued}} other {Merged {merged} pull requests, queued {queued}}}",
                { merged, queued },
              ),
            );
  },
  "ci-logs": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Read CI logs {count} time} other {Read CI logs {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to read CI logs {count} time} other {Tried to read CI logs {count} times}}",
            { count },
          ),
        );
  },
  "ci-rerun": ({ selected, done, resolve }) => {
    // A host can refuse a check it cannot re-run, such as one outside its CI.
    const outcomes = selected.flatMap((call) =>
      Array.isArray(call.output?.checks)
        ? call.output.checks.map((check) => asRecord(check)?.rerun === true)
        : [],
    );
    const rerun = outcomes.filter(Boolean).length;
    const refused = outcomes.length - rerun;
    let label: string;
    if (!done) {
      label = resolve(
        msg(
          "{count, plural, one {Tried to re-run CI {count} time} other {Tried to re-run CI {count} times}}",
          { count: selected.length },
        ),
      );
    } else if (outcomes.length === 0) {
      // An empty list means no check had failed, so nothing was asked of the host.
      label = selected.some((call) => Array.isArray(call.output?.checks))
        ? resolve(msg("Found no failed checks to re-run"))
        : resolve(
            msg("{count, plural, one {Re-ran CI {count} time} other {Re-ran CI {count} times}}", {
              count: selected.length,
            }),
          );
    } else if (rerun === 0) {
      label = resolve(
        msg(
          "{count, plural, one {Could not re-run {count} check} other {Could not re-run {count} checks}}",
          { count: refused },
        ),
      );
    } else if (refused === 0) {
      label = resolve(
        msg("{count, plural, one {Re-ran {count} check} other {Re-ran {count} checks}}", {
          count: rerun,
        }),
      );
    } else {
      label = resolve(
        msg(
          "{rerun, plural, one {Re-ran {rerun} check, {refused} refused} other {Re-ran {rerun} checks, {refused} refused}}",
          { rerun, refused },
        ),
      );
    }
    return { label, failedCount: refused };
  },
  "review-pr": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Reviewed {count} pull request} other {Reviewed {count} pull requests}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to review {count} pull request} other {Tried to review {count} pull requests}}",
            { count },
          ),
        );
  },
} satisfies ToolSummaryFormatters;
