import { msg } from "gt-i18n";
import { asRecord, countEntities, id } from "./callData.ts";
import type { ToolSummaryFormatters } from "./callData.ts";

export const orchestrationSummaries = {
  delegate: ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("taskId"));
    return done
      ? resolve(
          msg("{count, plural, one {Delegated {count} task} other {Delegated {count} tasks}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to delegate {count} task} other {Tried to delegate {count} tasks}}",
            { count },
          ),
        );
  },
  "thread-interrupt": ({ done, threadIds, resolve }) => {
    const count = countEntities(threadIds);
    return done
      ? resolve(
          msg(
            "{count, plural, one {Requested interrupts for {count} thread} other {Requested interrupts for {count} threads}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to interrupt {count} thread} other {Tried to interrupt {count} threads}}",
            { count },
          ),
        );
  },
  "workflow-stop": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("subagentId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Requested stops for {count} workflow} other {Requested stops for {count} workflows}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to stop {count} workflow} other {Tried to stop {count} workflows}}",
            { count },
          ),
        );
  },
  "task-cancel": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("taskId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Requested cancellation of {count} task} other {Requested cancellation of {count} tasks}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to cancel {count} task} other {Tried to cancel {count} tasks}}",
            { count },
          ),
        );
  },
  "schedule-create": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("scheduledTaskId"));
    return done
      ? resolve(
          msg("{count, plural, one {Scheduled {count} task} other {Scheduled {count} tasks}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to schedule {count} task} other {Tried to schedule {count} tasks}}",
            { count },
          ),
        );
  },
  "schedule-update": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("scheduledTaskId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Updated {count} scheduled task} other {Updated {count} scheduled tasks}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to update {count} scheduled task} other {Tried to update {count} scheduled tasks}}",
            { count },
          ),
        );
  },
  "schedule-delete": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("scheduledTaskId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Requested deletion of {count} scheduled task} other {Requested deletion of {count} scheduled tasks}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to delete {count} scheduled task} other {Tried to delete {count} scheduled tasks}}",
            { count },
          ),
        );
  },
  "schedule-run": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Requested {count} scheduled task run} other {Requested {count} scheduled task runs}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to request {count} scheduled task run} other {Tried to request {count} scheduled task runs}}",
            { count },
          ),
        );
  },
  "thread-fork": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Requested {count} thread fork} other {Requested {count} thread forks}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to request {count} thread fork} other {Tried to request {count} thread forks}}",
            { count },
          ),
        );
  },
  "thread-merge": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Requested {count} context merge} other {Requested {count} context merges}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to request {count} context merge} other {Tried to request {count} context merges}}",
            { count },
          ),
        );
  },
  "thread-update": ({ done, threadIds, resolve }) => {
    const count = countEntities(threadIds);
    return done
      ? resolve(
          msg("{count, plural, one {Updated {count} thread} other {Updated {count} threads}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to update {count} thread} other {Tried to update {count} threads}}",
            { count },
          ),
        );
  },
  "queue-read": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("queuedRunId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Read {count} queued message} other {Read {count} queued messages}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to read {count} queued message} other {Tried to read {count} queued messages}}",
            { count },
          ),
        );
  },
  "queue-edit": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("queuedRunId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Edited {count} queued message} other {Edited {count} queued messages}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to edit {count} queued message} other {Tried to edit {count} queued messages}}",
            { count },
          ),
        );
  },
  "queue-cancel": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("queuedRunId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Requested cancellation of {count} queued run} other {Requested cancellation of {count} queued runs}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to cancel {count} queued run} other {Tried to cancel {count} queued runs}}",
            { count },
          ),
        );
  },
  "queue-reorder": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("queuedRunId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Reordered {count} queued run} other {Reordered {count} queued runs}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to reorder {count} queued run} other {Tried to reorder {count} queued runs}}",
            { count },
          ),
        );
  },
  "queue-steer": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("queuedRunId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Requested steering with {count} queued message} other {Requested steering with {count} queued messages}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to steer with {count} queued message} other {Tried to steer with {count} queued messages}}",
            { count },
          ),
        );
  },
  "question-read": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("requestId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Read {count} pending question request} other {Read {count} pending question requests}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to read {count} pending question request} other {Tried to read {count} pending question requests}}",
            { count },
          ),
        );
  },
  "question-respond": ({ done, entityIds, resolve }) => {
    const count = countEntities(entityIds("requestId"));
    return done
      ? resolve(
          msg(
            "{count, plural, one {Answered {count} pending question request} other {Answered {count} pending question requests}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to answer {count} pending question request} other {Tried to answer {count} pending question requests}}",
            { count },
          ),
        );
  },
  "secret-request": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg("{count, plural, one {Asked for {count} secret} other {Asked for {count} secrets}}", {
            count,
          }),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to ask for {count} secret} other {Tried to ask for {count} secrets}}",
            { count },
          ),
        );
  },
  "thread-list": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Listed threads {count} time} other {Listed threads {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to list threads {count} time} other {Tried to list threads {count} times}}",
            { count },
          ),
        );
  },
  "task-status": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Checked task status {count} time} other {Checked task status {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to check task status {count} time} other {Tried to check task status {count} times}}",
            { count },
          ),
        );
  },
  "background-wait": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Updated background waits {count} time} other {Updated background waits {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to update background waits {count} time} other {Tried to update background waits {count} times}}",
            { count },
          ),
        );
  },
  "schedule-list": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Listed scheduled tasks {count} time} other {Listed scheduled tasks {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to list scheduled tasks {count} time} other {Tried to list scheduled tasks {count} times}}",
            { count },
          ),
        );
  },
  "thread-configuration": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Checked thread configuration {count} time} other {Checked thread configuration {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to check thread configuration {count} time} other {Tried to check thread configuration {count} times}}",
            { count },
          ),
        );
  },
  "thread-configure": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Set thread model {count} time} other {Set thread model {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to set thread model {count} time} other {Tried to set thread model {count} times}}",
            { count },
          ),
        );
  },
  "thread-search": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Searched threads {count} time} other {Searched threads {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to search threads {count} time} other {Tried to search threads {count} times}}",
            { count },
          ),
        );
  },
  "thread-transfers": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Checked thread transfers {count} time} other {Checked thread transfers {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to check thread transfers {count} time} other {Tried to check thread transfers {count} times}}",
            { count },
          ),
        );
  },
  "thread-organize": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Organized threads {count} time} other {Organized threads {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to organize threads {count} time} other {Tried to organize threads {count} times}}",
            { count },
          ),
        );
  },
  "queue-list": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Listed queued messages {count} time} other {Listed queued messages {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to list queued messages {count} time} other {Tried to list queued messages {count} times}}",
            { count },
          ),
        );
  },
  "question-list": ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Listed pending questions {count} time} other {Listed pending questions {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to list pending questions {count} time} other {Tried to list pending questions {count} times}}",
            { count },
          ),
        );
  },
  capabilities: ({ selected, done, resolve }) => {
    const count = selected.length;
    return done
      ? resolve(
          msg(
            "{count, plural, one {Checked orchestration capabilities {count} time} other {Checked orchestration capabilities {count} times}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Tried to check orchestration capabilities {count} time} other {Tried to check orchestration capabilities {count} times}}",
            { count },
          ),
        );
  },
  "thread-read": ({ selected, done, threadIds, resolve }) => {
    if (threadIds.every((value) => value !== undefined)) {
      const count = new Set(threadIds).size;
      return done
        ? resolve(
            msg("{count, plural, one {Read {count} thread} other {Read {count} threads}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {Tried to read {count} thread} other {Tried to read {count} threads}}",
              { count },
            ),
          );
    } else {
      const count = selected.length;
      return done
        ? resolve(
            msg(
              "{count, plural, one {Read threads {count} time} other {Read threads {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {Tried to read threads {count} time} other {Tried to read threads {count} times}}",
              { count },
            ),
          );
    }
  },
  "thread-wait": ({ selected, done, threadIds, resolve }) => {
    if (threadIds.every((value) => value !== undefined)) {
      const count = new Set(threadIds).size;
      return done
        ? resolve(
            msg(
              "{count, plural, one {Waited on {count} thread} other {Waited on {count} threads}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {Tried to wait on {count} thread} other {Tried to wait on {count} threads}}",
              { count },
            ),
          );
    } else {
      const count = selected.length;
      return done
        ? resolve(
            msg(
              "{count, plural, one {Waited on threads {count} time} other {Waited on threads {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {Tried to wait on threads {count} time} other {Tried to wait on threads {count} times}}",
              { count },
            ),
          );
    }
  },
  "thread-send": ({ selected, done, threadIds, resolve }) => {
    const messages = countEntities(selected.map((call) => id(call.output?.messageId)));
    const threads = new Set(threadIds).size;
    if (!threadIds.every((value) => value !== undefined)) {
      const count = messages;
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
    } else if (messages === threads && messages > 1) {
      return done
        ? resolve(
            msg(
              "{threads, plural, one {Sent messages to {threads} thread} other {Sent messages to {threads} threads}}",
              { threads },
            ),
          )
        : resolve(
            msg(
              "{threads, plural, one {Tried to send messages to {threads} thread} other {Tried to send messages to {threads} threads}}",
              { threads },
            ),
          );
    } else {
      return done
        ? resolve(
            msg(
              "{messages, plural, one {Sent {messages} message to {threads, plural, one {{threads} thread} other {{threads} threads}}} other {Sent {messages} messages to {threads, plural, one {{threads} thread} other {{threads} threads}}}}",
              { messages, threads },
            ),
          )
        : resolve(
            msg(
              "{messages, plural, one {Tried to send {messages} message to {threads, plural, one {{threads} thread} other {{threads} threads}}} other {Tried to send {messages} messages to {threads, plural, one {{threads} thread} other {{threads} threads}}}}",
              { messages, threads },
            ),
          );
    }
  },
  "thread-create": ({ completed, selected, resolve }) => {
    const createdIds: string[] = [];
    const resultsKnown =
      completed.length > 0 &&
      completed.every((call) => {
        const threads = Array.isArray(call.output?.threads) ? call.output.threads : [call.output];
        return threads.every((thread) => {
          const record = asRecord(thread);
          if (record?.status === "rolled_back") return true;
          const threadId = id(record?.threadId);
          if (!threadId) return false;
          createdIds.push(threadId);
          return true;
        });
      });
    if (resultsKnown) {
      const count = new Set(createdIds).size;
      return resolve(
        msg("{count, plural, one {Created {count} thread} other {Created {count} threads}}", {
          count,
        }),
      );
    } else {
      const count = selected.length;
      return resolve(
        msg(
          "{count, plural, one {Requested thread creation {count} time} other {Requested thread creation {count} times}}",
          { count },
        ),
      );
    }
  },
} satisfies ToolSummaryFormatters;
