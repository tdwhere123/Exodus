import { msg } from "gt-i18n";
import { countEntities, id, type ToolSummaryFormatters } from "./callData.ts";

export const workspaceSummaries = {
  "file-draft": ({ completed, done, resolve }) => {
    if (
      completed.some(
        ({ output }) => output?.operation === "submit_task" || output?.operation === "submit",
      )
    )
      return resolve(msg("Proposed file changes"));
    if (completed.some(({ output }) => output?.operation === "read_base"))
      return resolve(msg("Read file proposal baseline"));
    return resolve(
      done ? msg("File draft operation completed") : msg("File draft operation requested"),
    );
  },
  "worktree-handoff": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("worktreePath"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Handed off to {count} worktree} other {Handed off to {count} worktrees}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to hand off to {count} worktree} other {Tried to hand off to {count} worktrees}}",
            { count },
          ),
        );
  },
  "project-read": ({ done, projectIds, resolve }) => {
    const count = countEntities(projectIds);
    return done
      ? resolve(
          msg("{count, plural, one {Read {count} project} other {Read {count} projects}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to read {count} project} other {Tried to read {count} projects}}",
            { count },
          ),
        );
  },
  "project-create": ({ done, projectIds, resolve }) => {
    const count = countEntities(projectIds);
    return done
      ? resolve(
          msg(
            "{count, plural, one {Registered {count} project} other {Registered {count} projects}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to register {count} project} other {Tried to register {count} projects}}",
            { count },
          ),
        );
  },
  "project-update": ({ done, projectIds, resolve }) => {
    const count = countEntities(projectIds);
    return done
      ? resolve(
          msg("{count, plural, one {Updated {count} project} other {Updated {count} projects}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to update {count} project} other {Tried to update {count} projects}}",
            { count },
          ),
        );
  },
  "project-delete": ({ done, projectIds, resolve }) => {
    const count = countEntities(projectIds);
    return done
      ? resolve(
          msg("{count, plural, one {Deleted {count} project} other {Deleted {count} projects}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to delete {count} project} other {Tried to delete {count} projects}}",
            { count },
          ),
        );
  },
  "project-clone": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("cwd"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Cloned {count} repository} other {Cloned {count} repositories}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to clone {count} repository} other {Tried to clone {count} repositories}}",
            { count },
          ),
        );
  },
  "environment-link": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Asked to link {count} environment} other {Asked to link {count} environments}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to ask to link {count} environment} other {Tried to ask to link {count} environments}}",
            { count },
          ),
        );
  },
  "environment-unlink": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("environmentId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Forgot {count} linked environment} other {Forgot {count} linked environments}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to forget {count} linked environment} other {Tried to forget {count} linked environments}}",
            { count },
          ),
        );
  },
  "attachment-prepare": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("attachmentId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Prepared {count} attachment upload} other {Prepared {count} attachment uploads}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to prepare {count} attachment upload} other {Tried to prepare {count} attachment uploads}}",
            { count },
          ),
        );
  },
  "attachment-discard": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("attachmentId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Discarded {count} pending attachment} other {Discarded {count} pending attachments}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to discard {count} pending attachment} other {Tried to discard {count} pending attachments}}",
            { count },
          ),
        );
  },
  "html-preview": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Previewed {count} HTML page} other {Previewed {count} HTML pages}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to preview {count} HTML page} other {Tried to preview {count} HTML pages}}",
            { count },
          ),
        );
  },
  "html-render": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Rendered {count} HTML page} other {Rendered {count} HTML pages}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to render {count} HTML page} other {Tried to render {count} HTML pages}}",
            { count },
          ),
        );
  },
  "send-to-user": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg("{count, plural, one {Sent {count} message} other {Sent {count} messages}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to send {count} message} other {Tried to send {count} messages}}",
            { count },
          ),
        );
  },
  "worktree-list": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Listed workspace branches {count} time} other {Listed workspace branches {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to list workspace branches {count} time} other {Tried to list workspace branches {count} times}}",
            { count },
          ),
        );
  },
  "worktree-status": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Checked worktree status {count} time} other {Checked worktree status {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to check worktree status {count} time} other {Tried to check worktree status {count} times}}",
            { count },
          ),
        );
  },
  "project-list": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Listed projects {count} time} other {Listed projects {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to list projects {count} time} other {Tried to list projects {count} times}}",
            { count },
          ),
        );
  },
  "environment-read": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Checked environment preferences {count} time} other {Checked environment preferences {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to check environment preferences {count} time} other {Tried to check environment preferences {count} times}}",
            { count },
          ),
        );
  },
  "environment-update": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Updated environment preferences {count} time} other {Updated environment preferences {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to update environment preferences {count} time} other {Tried to update environment preferences {count} times}}",
            { count },
          ),
        );
  },
  "theme-read": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Checked themes {count} time} other {Checked themes {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to check themes {count} time} other {Tried to check themes {count} times}}",
            { count },
          ),
        );
  },
  "theme-set": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Set the theme {count} time} other {Set the theme {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to set the theme {count} time} other {Tried to set the theme {count} times}}",
            { count },
          ),
        );
  },
  "environment-links": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Listed linked environments {count} time} other {Listed linked environments {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to list linked environments {count} time} other {Tried to list linked environments {count} times}}",
            { count },
          ),
        );
  },
  browser: ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Used browser {count} time} other {Used browser {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to use browser {count} time} other {Tried to use browser {count} times}}",
            { count },
          ),
        );
  },
  device: ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Used device controls {count} time} other {Used device controls {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to use device controls {count} time} other {Tried to use device controls {count} times}}",
            { count },
          ),
        );
  },
  "attachment-send": ({ selected, done, threadIds, resolve }) => {
    const messages = new Map<string, (typeof selected)[number]>();
    selected.forEach((call, index) =>
      messages.set(id(call.output?.messageId) ?? `call-${index}`, call),
    );
    const attachments = [...messages.values()].reduce(
      (count, call) =>
        count + (Array.isArray(call.input?.attachments) ? call.input.attachments.length : 0),
      0,
    );
    const countsKnown = [...messages.values()].every(
      (call) => Array.isArray(call.input?.attachments) && call.input.attachments.length > 0,
    );
    const threads = new Set(threadIds).size;
    const count = selected.length;
    if (threadIds.every((value) => value !== undefined)) {
      return countsKnown
        ? done
          ? resolve(
              msg(
                "{attachments, plural, one {Sent {attachments} attachment to {threads, plural, one {{threads} thread} other {{threads} threads}}} other {Sent {attachments} attachments to {threads, plural, one {{threads} thread} other {{threads} threads}}}}",
                { attachments, threads },
              ),
            )
          : resolve(
              msg(
                "{attachments, plural, one {Tried to send {attachments} attachment to {threads, plural, one {{threads} thread} other {{threads} threads}}} other {Tried to send {attachments} attachments to {threads, plural, one {{threads} thread} other {{threads} threads}}}}",
                { attachments, threads },
              ),
            )
        : done
          ? resolve(
              msg(
                "{count, plural, one {Sent attachments to {threads, plural, one {{threads} thread} other {{threads} threads}} {count} time} other {Sent attachments to {threads, plural, one {{threads} thread} other {{threads} threads}} {count} times}}",
                { threads, count },
              ),
            )
          : resolve(
              msg(
                "{count, plural, one {Tried to send attachments to {threads, plural, one {{threads} thread} other {{threads} threads}} {count} time} other {Tried to send attachments to {threads, plural, one {{threads} thread} other {{threads} threads}} {count} times}}",
                { threads, count },
              ),
            );
    } else {
      return countsKnown
        ? done
          ? resolve(
              msg(
                "{attachments, plural, one {Sent {attachments} attachment} other {Sent {attachments} attachments}}",
                { attachments },
              ),
            )
          : resolve(
              msg(
                "{attachments, plural, one {Tried to send {attachments} attachment} other {Tried to send {attachments} attachments}}",
                { attachments },
              ),
            )
        : done
          ? resolve(
              msg(
                "{count, plural, one {Sent attachments {count} time} other {Sent attachments {count} times}}",
                { count },
              ),
            )
          : resolve(
              msg(
                "{count, plural, one {Tried to send attachments {count} time} other {Tried to send attachments {count} times}}",
                { count },
              ),
            );
    }
  },
} satisfies ToolSummaryFormatters;
