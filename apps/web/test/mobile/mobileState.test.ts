import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect, it } from "@effect/vitest";

import {
  INITIAL_MOBILE_NAV_STATE,
  MOBILE_INBOX_CATEGORIES,
  deriveMobileHostConnectionState,
  getInboxCategoryLabel,
  groupActivityDecks,
  mobileNavReducer,
} from "~/mobile/mobileState";

const RAW_COLOR_LITERAL_RE =
  /#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\brgba?\(|\bhsla?\(|\boklch\(|\boklab\(/iu;

describe("mobileState (navigation & deck grouping)", () => {
  it("steps through all 6 inbox content categories and switches viewMode cleanly", () => {
    let state = INITIAL_MOBILE_NAV_STATE;
    expect(state.inboxViewMode).toBe("cards");
    expect(state.inboxCategory).toBe("all");
    expect(getInboxCategoryLabel(state.inboxCategory)).toBe("All");

    state = mobileNavReducer(state, { type: "select-inbox-view-mode", viewMode: "timeline" });
    expect(state.inboxViewMode).toBe("timeline");
    expect(state.inboxCategory).toBe("all");

    for (let i = 1; i < MOBILE_INBOX_CATEGORIES.length; i += 1) {
      state = mobileNavReducer(state, { type: "step-inbox-category", delta: 1 });
      expect(state.inboxCategory).toBe(MOBILE_INBOX_CATEGORIES[i]?.id);
    }

    // Clamp at last category
    state = mobileNavReducer(state, { type: "step-inbox-category", delta: 1 });
    expect(state.inboxCategory).toBe("archive");

    // Step back to project
    state = mobileNavReducer(state, { type: "select-inbox-category", category: "project" });
    expect(state.inboxCategory).toBe("project");
    expect(getInboxCategoryLabel(state.inboxCategory)).toBe("Projects");
  });

  it("handles overlay back stack cleanly (monitoring/model-picker -> settings -> workspace-menu -> closed)", () => {
    let state = mobileNavReducer(INITIAL_MOBILE_NAV_STATE, {
      type: "open-overlay",
      overlay: "workspace-menu",
    });
    state = mobileNavReducer(state, { type: "open-overlay", overlay: "settings-overview" });
    state = mobileNavReducer(state, { type: "open-overlay", overlay: "settings-monitoring" });
    expect(state.overlay).toBe("settings-monitoring");

    state = mobileNavReducer(state, { type: "close-overlay" });
    expect(state.overlay).toBe("settings-overview");

    state = mobileNavReducer(state, { type: "open-overlay", overlay: "settings-model-picker" });
    expect(state.overlay).toBe("settings-model-picker");
    state = mobileNavReducer(state, { type: "close-overlay" });
    expect(state.overlay).toBe("settings-overview");

    state = mobileNavReducer(state, { type: "close-overlay" });
    expect(state.overlay).toBe("workspace-menu");

    state = mobileNavReducer(state, { type: "close-overlay" });
    expect(state.overlay).toBeNull();
  });

  it("returns from diff-stage directly to chat tab", () => {
    let state = mobileNavReducer(INITIAL_MOBILE_NAV_STATE, {
      type: "open-bot-chat",
      botId: "bot-1",
    });
    state = mobileNavReducer(state, { type: "open-overlay", overlay: "diff-stage" });
    expect(state.overlay).toBe("diff-stage");

    state = mobileNavReducer(state, { type: "close-overlay" });
    expect(state.tab).toBe("chat");
    expect(state.overlay).toBeNull();
  });

  it("toggles notification decks independently and keeps composer draft out of navigation state", () => {
    let state = mobileNavReducer(INITIAL_MOBILE_NAV_STATE, {
      type: "toggle-deck",
      deckId: "pull-request:repo-1",
    });
    expect(state.expandedDeckIds["pull-request:repo-1"]).toBe(true);

    state = mobileNavReducer(state, {
      type: "toggle-deck",
      deckId: "pull-request:repo-1",
    });
    expect(state.expandedDeckIds["pull-request:repo-1"]).toBe(false);
    expect("composerDraft" in state).toBe(false);
  });

  it("filters and groups activity entries into decks by inbox category", () => {
    const entries = [
      {
        id: "e1",
        summary: "PR #1 通过检查\n所有检查已通过",
        sourceLabel: "repo · GitHub PR",
        timestampLabel: "4 分钟前",
        observedSource: {
          kind: "pull-request" as const,
          scope: "repo-pr",
          label: "repo · GitHub PR",
        },
      },
      {
        id: "e2",
        summary: "PR #2 收到审阅意见\n补充单测",
        sourceLabel: "repo · GitHub PR",
        timestampLabel: "10 分钟前",
        observedSource: {
          kind: "pull-request" as const,
          scope: "repo-pr",
          label: "repo · GitHub PR",
        },
      },
      {
        id: "e3",
        summary: "发布提醒\n可提交内测",
        sourceLabel: "团队邮件 · Gmail",
        timestampLabel: "15 分钟前",
        observedSource: { kind: "gmail" as const, scope: "team-mail", label: "团队邮件 · Gmail" },
      },
    ];

    const projectDecks = groupActivityDecks(entries, "project");
    expect(projectDecks).toHaveLength(1);
    expect(projectDecks[0]?.items).toHaveLength(2);

    const mailDecks = groupActivityDecks(entries, "mail");
    expect(mailDecks).toHaveLength(1);
    expect(mailDecks[0]?.items).toHaveLength(1);
  });

  it("derives explicit unpaired, connecting, connected, and offline host states", () => {
    expect(
      deriveMobileHostConnectionState({
        environmentId: null,
        phase: null,
        savedEnvironmentCount: 0,
        hasPrimaryEnvironment: false,
      }),
    ).toBe("unpaired");

    expect(
      deriveMobileHostConnectionState({
        environmentId: "env-1",
        phase: "connecting",
        savedEnvironmentCount: 1,
        hasPrimaryEnvironment: false,
      }),
    ).toBe("connecting");

    expect(
      deriveMobileHostConnectionState({
        environmentId: "env-1",
        phase: "reconnecting",
        savedEnvironmentCount: 1,
        hasPrimaryEnvironment: false,
      }),
    ).toBe("connecting");

    expect(
      deriveMobileHostConnectionState({
        environmentId: "env-1",
        phase: "connected",
        savedEnvironmentCount: 1,
        hasPrimaryEnvironment: false,
      }),
    ).toBe("connected");

    expect(
      deriveMobileHostConnectionState({
        environmentId: "env-1",
        phase: "disconnected",
        savedEnvironmentCount: 1,
        hasPrimaryEnvironment: false,
      }),
    ).toBe("offline");

    expect(
      deriveMobileHostConnectionState({
        environmentId: "env-1",
        phase: "blocked",
        savedEnvironmentCount: 1,
        hasPrimaryEnvironment: true,
      }),
    ).toBe("offline");
  });

  it.effect(
    "keeps mobile CSS free of paper-fiber textures, raw color literals, and --desk-* vars",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const mobileDir = path.resolve(import.meta.dirname, "../../src/mobile");
        const entries = yield* fs.readDirectory(mobileDir);
        const cssFiles = entries.filter((entry) => entry.endsWith(".css")).toSorted();
        expect(cssFiles).toContain("mobileR10.css");

        for (const file of cssFiles) {
          const css = yield* fs.readFileString(path.join(mobileDir, file));
          expect(css, `${file} must not reference paper-fiber`).not.toMatch(/paper-fiber/i);
          expect(css, `${file} must not declare --desk-* vars`).not.toMatch(/--desk-/i);
          expect(css, `${file} must contain zero raw color literals`).not.toMatch(
            RAW_COLOR_LITERAL_RE,
          );
        }

        const mainCss = yield* fs.readFileString(path.join(mobileDir, "mobileR10.css"));
        expect(mainCss).toContain("var(--ex-surface)");
        expect(mainCss).toContain("var(--ex-canvas)");
        expect(mainCss).toContain("var(--ex-accent)");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
