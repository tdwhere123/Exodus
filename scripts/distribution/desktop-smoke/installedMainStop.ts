// @effect-diagnostics nodeBuiltinImport:off -- Own one bounded diagnostic timer at the CLI boundary.
import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import type {
  ModelReply,
  startLocalModelEndpoint,
} from "../../../apps/server/test/testkit/model/localModelEndpoint.ts";
import { createMainStopDiagnostic } from "./installedMainStopDiagnostic.ts";
import { FRESH_BOT_NAME } from "./seedBotHistory.ts";

type Endpoint = Awaited<ReturnType<typeof startLocalModelEndpoint>>;
type Gate = { readonly promise: Promise<void>; readonly resolve: () => void };
type TextFixture = {
  readonly prompt: string;
  readonly nextPrompt: string;
  readonly reply: string;
  readonly lateReply: string;
};

type DurableStop = {
  readonly id: string;
  readonly thread: string;
  readonly runs: ReadonlyArray<{ readonly id: string; readonly userMessageId: string }>;
};

function requireMatchingReceipts(databasePath: string, conversationId: string, state: DurableStop) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 750 });
  try {
    const receipts = db
      .prepare(
        `SELECT command, json_extract(outcome_json, '$.kind') AS kind,
        json_extract(outcome_json, '$.value.conversationId') AS conversation,
        json_extract(outcome_json, '$.value.bindingId') AS binding,
        json_extract(outcome_json, '$.value.threadId') AS thread,
        json_extract(outcome_json, '$.value.runId') AS run,
        json_extract(outcome_json, '$.value.messageId') AS message
      FROM exodus_command_receipts
      WHERE command IN ('main.send', 'main.stopRun', 'main.resumeQueue') LIMIT 4`,
      )
      .all();
    NodeAssert.equal(receipts.length, 3);
    NodeAssert.ok(
      receipts.every(
        (row) =>
          row.kind === "success" &&
          row.conversation === conversationId &&
          row.binding === state.id &&
          row.thread === state.thread,
      ),
    );
    const stops = receipts.filter(({ command }) => command === "main.stopRun");
    NodeAssert.equal(stops.length, 1);
    NodeAssert.equal(stops[0]?.run, state.runs[0]?.id);
    const sends = receipts.filter(({ command }) => command === "main.send");
    NodeAssert.deepEqual(
      sends.map(({ message }) => message).sort(),
      state.runs.map(({ userMessageId }) => userMessageId).sort(),
    );
  } finally {
    db.close();
  }
}

interface BrowserStopJourney {
  readonly mainStopModelReplies: (input: {
    readonly reply: string;
    readonly lateReply: string;
    readonly modelReached: Gate;
    readonly releaseStoppedReply: Gate;
  }) => ReadonlyArray<ModelReply>;
  readonly readMainStopState: (
    databasePath: string,
    conversationId: string,
  ) => DurableStop | undefined;
  readonly exerciseMainStop: (
    input: TextFixture & {
      readonly initialLink: Page;
      readonly openBot: (page: Page) => Promise<{
        readonly page: Page;
        readonly context: { readonly close: () => Promise<void> };
        readonly timeline: Locator;
      }>;
      readonly selectJourneyBot: (page: Page) => Promise<void>;
      readonly restartHost: () => Promise<Page>;
      readonly readState: () => unknown;
      readonly readSecondTurnDiagnostic?: (page: Page, error: unknown) => Promise<unknown>;
      readonly endpoint: Endpoint;
      readonly model: string;
      readonly modelReached: Gate;
      readonly releaseStoppedReply: Gate;
      readonly markStage: (stage: string) => void;
      readonly timeLimit: number;
      readonly withTimeout: <A>(promise: Promise<A>, message: string) => Promise<A>;
    },
  ) => Promise<void>;
}

export async function prepareInstalledMainStop(text: TextFixture) {
  // Reuse the exact browser journey rather than maintain another sequence of UI/replay assertions.
  const witness: BrowserStopJourney = await import(
    new URL("../../../.github/scripts/main-stop-journey.mjs", import.meta.url).href
  );
  const modelReached = Promise.withResolvers<void>();
  const releaseStoppedReply = Promise.withResolvers<void>();
  return {
    replies: witness.mainStopModelReplies({ ...text, modelReached, releaseStoppedReply }),
    release: releaseStoppedReply.resolve,
    async run(input: {
      readonly page: Page;
      readonly databasePath: string;
      readonly conversationId: string;
      readonly endpoint: Endpoint;
      readonly model: string;
      readonly closeApp: () => Promise<void>;
      readonly reopenApp: () => Promise<Page>;
      readonly markStage: (stage: string) => void;
      readonly timeLimit: number;
    }) {
      const selectJourneyBot = async (page: Page) => {
        page.setDefaultTimeout(input.timeLimit);
        await page
          .locator('[data-relation="contacts-rail"]')
          .getByRole("button", { name: new RegExp(FRESH_BOT_NAME) })
          .click();
        await page
          .locator(
            '[data-slot="exodus-composer"][data-target-kind="main"]:is([data-thread-status="no_thread"],[data-thread-status="ready"])',
          )
          .waitFor({ state: "visible" });
      };
      const readState = () => witness.readMainStopState(input.databasePath, input.conversationId);
      const diagnostic =
        process.platform === "darwin" && process.arch === "x64"
          ? createMainStopDiagnostic(text.nextPrompt, input)
          : undefined;
      await witness.exerciseMainStop({
        ...text,
        initialLink: input.page,
        openBot: async (page) => {
          await selectJourneyBot(page);
          return {
            page,
            context: { close: input.closeApp },
            timeline: page.locator('[data-slot="conversation-timeline-message"]'),
          };
        },
        selectJourneyBot,
        restartHost:
          diagnostic === undefined
            ? input.reopenApp
            : async () => {
                const page = await input.reopenApp();
                await diagnostic.observe(page);
                return page;
              },
        readState,
        ...(diagnostic === undefined ? {} : { readSecondTurnDiagnostic: diagnostic.read }),
        endpoint: input.endpoint,
        model: input.model,
        modelReached,
        releaseStoppedReply,
        markStage: input.markStage,
        timeLimit: input.timeLimit,
        async withTimeout(promise, message) {
          const timer = new AbortController();
          try {
            return await Promise.race([
              promise,
              NodeTimersPromises.setTimeout(input.timeLimit, undefined, {
                signal: timer.signal,
              }).then(() => {
                throw new Error(message);
              }),
            ]);
          } finally {
            timer.abort();
          }
        },
      });
      const completed = readState();
      NodeAssert.ok(completed);
      input.markStage("main-stop-terminal-receipts");
      requireMatchingReceipts(input.databasePath, input.conversationId, completed);
      input.markStage("main-stop-normal-quit-after-recovery");
      await input.closeApp();
      input.markStage("main-stop-quit-readback-receipts");
      NodeAssert.deepEqual(readState(), completed);
      requireMatchingReceipts(input.databasePath, input.conversationId, completed);
      NodeAssert.equal(input.endpoint.requestCount, 2);
    },
  };
}
