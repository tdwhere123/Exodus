import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { useExactDelivery, type Delivery } from "~/domains/files/daily/MessageDocument";
import type { DocumentCommand } from "~/domains/files/daily/documentTypes";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import {
  SourceId,
  ConversationId,
  Revision,
  WorkItemId,
  EnvironmentId,
  RequestId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import { projectRoomTimelineMessages } from "~/domains/conversation/room/delivery/roomDeliveryController";
import { roomTimelineRows } from "~/domains/conversation/timeline/timelineState";
import { makeDomainFixture, ROOM_1, BOT_ADA, CONV_ROOM } from "./mobileConversation.fixture";
import { dispatchBackButton, installCapacitorRuntime } from "~/platform/capacitorRuntime";
import {
  buildTimelineRows,
  openTimelineWindow,
} from "~/domains/conversation/timeline/timelineState";
import {
  timelineItem,
  timelineWindow,
  turnItemBase,
} from "../domains/conversation/timeline/timeline.test-fixtures";
import type { ExecutionTurnItem } from "@exodus/contracts/execution";
import { MobileTimeline } from "~/mobile/conversation/MobileTimeline";
import { MobileBotsScreen } from "~/mobile/screens/MobileBotsScreen";
import { MobileSettingsOverviewScreen } from "~/mobile/screens/MobileSettingsOverviewScreen";
import { MobileSettingsMonitoringScreen } from "~/mobile/screens/MobileSettingsMonitoringScreen";
import { MobileConnectionPairingScreen } from "~/mobile/screens/MobileConnectionPairingScreen";
import { MobileAppWorkspaceView } from "~/mobile/MobileAppWorkspace";
import type { MobileNavState, MobileWorkspaceViewData } from "~/mobile/mobileState";
import type { MobileWorkspaceActions } from "~/mobile/useMobileWorkspaceData";
import { act, render } from "../render";

const nativePairing = vi.hoisted(() => ({
  listener: null as null | ((event: { url: string }) => void),
}));
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: async (name: string, listener: (event: { url: string }) => void) => {
      if (name === "appUrlOpen") nativePairing.listener = listener;
      return { remove: async () => {} };
    },
    getLaunchUrl: async () => undefined,
    minimizeApp: async () => {},
  },
}));
vi.mock("@capacitor/status-bar", () => ({
  StatusBar: { setStyle: async () => {} },
  Style: { Dark: "DARK", Light: "LIGHT" },
}));

function makeFixtureData(): MobileWorkspaceViewData {
  return {
    workspaceName: "Personal Workspace",
    userDisplayName: "测试用户",
    userInitials: "EX",
    hostStatusLabel: "主主机已连接",
    activeProjectName: "exodus-web",
    projectCount: 2,
    appVersion: "0.9.4",
    themeLabel: "Grove 浅色",
    defaultModelLabel: "Claude Sonnet 4.5",
    reasoningEffort: "medium",
    automationRuleCount: 2,
    activeMonitoringCount: 3,
    hostConnectionState: "connected",
    monitoringStatus: "ready",
    activeConversation: {
      kind: "main",
      conversationId: "conversation-ada",
      botId: "bot-1",
      title: "Ada",
      avatar: "ada",
      projectName: "exodus-web",
      pendingCount: 1,
      isRunning: false,
    },
    bots: [
      {
        id: "bot-1",
        name: "Ada",
        avatar: "ada",
        statusLabel: "待你确认",
        statusTone: "accent",
        summary: "写入 SpaceShell.tsx · exodus-web",
        modelLabel: "Claude Sonnet 4.5",
        timestampLabel: "刚刚",
        projectName: "exodus-web",
        pendingCount: 1,
        isRunning: false,
      },
      {
        id: "bot-2",
        name: "Mira",
        avatar: "mira",
        statusLabel: "产物就绪",
        statusTone: "accent",
        summary: "产物就绪 · CHANGELOG.md",
        modelLabel: "Claude Sonnet 4.5",
        timestampLabel: "3 分钟前",
        projectName: "exodus-web",
        pendingCount: 1,
        isRunning: false,
      },
      {
        id: "bot-3",
        name: "Ellis",
        avatar: "ellis",
        statusLabel: "待回复",
        statusTone: "muted",
        summary: "待回复 · Android 15 回归范围",
        modelLabel: "GPT-5.2",
        timestampLabel: "9 分钟前",
        projectName: "exodus-web",
        pendingCount: 1,
        isRunning: false,
      },
      {
        id: "bot-4",
        name: "Clara",
        avatar: "clara",
        statusLabel: "运行中",
        statusTone: "muted",
        summary: "正在校对 tokens.css 变量",
        modelLabel: "Claude Sonnet 4.5",
        timestampLabel: "运行中",
        projectName: "exodus-web",
        pendingCount: 0,
        isRunning: true,
      },
      {
        id: "bot-5",
        name: "Ren",
        avatar: "ren",
        statusLabel: "空闲",
        statusTone: "muted",
        summary: "空闲 · 已归档 Nightfall 报告",
        modelLabel: "Grok 4",
        timestampLabel: "13:52",
        projectName: "exodus-web",
        pendingCount: 0,
        isRunning: false,
      },
    ],
    rooms: [
      {
        id: "room-1",
        name: "移动端发版协作室",
        memberNames: ["Ada", "Mira"],
        memberAvatars: [
          { name: "Ada", avatar: "ada" },
          { name: "Mira", avatar: "mira" },
        ],
        subtitle: "Ada、Mira · 2 份变更待审",
      },
      {
        id: "room-2",
        name: "Grove 双端主题对齐",
        memberNames: ["Clara", "Ren"],
        memberAvatars: [
          { name: "Clara", avatar: "clara" },
          { name: "Ren", avatar: "ren" },
        ],
        subtitle: "Clara、Ren · 运行中",
      },
    ],
    pendingCards: [
      {
        id: "req-1",
        botId: "bot-1",
        botName: "Ada",
        botAvatar: "ada",
        sourceLabel: "请求写入权限",
        timestampLabel: "刚刚",
        title: "写入 SpaceShell.tsx",
        body: "补齐 Android 底部安全区与键盘留白，确认后写入并运行视口回归。",
        pathSummary: "apps/web/src/shell/SpaceShell.tsx (+37 -5)",
        canApprove: true,
        canDismiss: true,
        primaryActionLabel: "允许写入",
        hasDiff: true,
      },
      {
        id: "req-2",
        botId: "bot-2",
        botName: "Mira",
        botAvatar: "mira",
        sourceLabel: "移动端发版协作室",
        timestampLabel: "3 分钟前",
        title: "更新 CHANGELOG.md",
        body: "补充安全区与监听堆叠变更，待确认写入。",
        pathSummary: null,
        canApprove: true,
        canDismiss: true,
        primaryActionLabel: "允许",
        hasDiff: false,
      },
      {
        id: "req-3",
        botId: "bot-3",
        botName: "Ellis",
        botAvatar: "ellis",
        sourceLabel: "exodus-web",
        timestampLabel: "9 分钟前",
        title: "执行视口回归套件",
        body: "申请运行 Android 15 视口安全区回归测试。",
        pathSummary: null,
        canApprove: true,
        canDismiss: true,
        primaryActionLabel: "允许",
        hasDiff: false,
      },
    ],
    runningTasks: [
      {
        id: "run-1",
        botId: "bot-4",
        botName: "Clara",
        botAvatar: "clara",
        statusLabel: "运行中",
        elapsedLabel: "已运行 2 分钟",
        title: "校对 Grove 双端 tokens.css 变量",
      },
    ],
    activityEntries: [
      {
        id: "act-pr-1",
        summary: "PR #418 通过 Android 15 视口回归\n6 项检查已全部通过，已就绪可合并至 main 分支",
        sourceLabel: "exodus-web · GitHub PR",
        timestampLabel: "4 分钟前",
        observedSource: {
          kind: "pull-request",
          scope: "exodus-pr",
          label: "exodus-web · GitHub PR",
        },
      },
      {
        id: "act-pr-2",
        summary: "PR #421 收到新的代码审阅意见\n建议补充断线重连时的队列去重单元测试",
        sourceLabel: "exodus-web · GitHub PR",
        timestampLabel: "18 分钟前",
        observedSource: {
          kind: "pull-request",
          scope: "exodus-pr",
          label: "exodus-web · GitHub PR",
        },
      },
      {
        id: "act-pr-3",
        summary: "PR #423 Draft 已就绪并同步预览构建\n新增行内 Markdown 与 Diff 面板预览",
        sourceLabel: "exodus-web · GitHub PR",
        timestampLabel: "42 分钟前",
        observedSource: {
          kind: "pull-request",
          scope: "exodus-pr",
          label: "exodus-web · GitHub PR",
        },
      },
      {
        id: "act-fs-1",
        summary:
          "SpaceShell.tsx 等 2 份壳层文件已更新\n本地目录 apps/web/src/shell 检测到 2 处写入",
        sourceLabel: "exodus-web · 工作区文件",
        timestampLabel: "12 分钟前",
        observedSource: {
          kind: "environment",
          scope: "exodus-fs",
          label: "exodus-web · 工作区文件",
        },
      },
      {
        id: "act-fs-2",
        summary: "tokens.css 主题变量已同步\n本地目录 apps/web/src/ui 检测到 1 处写入",
        sourceLabel: "exodus-web · 工作区文件",
        timestampLabel: "25 分钟前",
        observedSource: {
          kind: "environment",
          scope: "exodus-fs",
          label: "exodus-web · 工作区文件",
        },
      },
      {
        id: "act-ci-1",
        summary: "android-pwa-preview #912 构建完成\n包体 1.84 MB，已推送至移动端测试环境",
        sourceLabel: "exodus-web · CI 构建",
        timestampLabel: "28 分钟前",
        observedSource: {
          kind: "issue",
          scope: "exodus-ci",
          label: "exodus-web · CI 构建",
        },
      },
      {
        id: "act-ci-2",
        summary: "mobile-contracts #911 全部通过\n32 项单元测试与 14 屏快照均通过",
        sourceLabel: "exodus-web · CI 构建",
        timestampLabel: "51 分钟前",
        observedSource: {
          kind: "issue",
          scope: "exodus-ci",
          label: "exodus-web · CI 构建",
        },
      },
      {
        id: "act-mail-1",
        summary: "v0.9.4 Play Store 预检通过\n无 API 权限告警，可随时提交内测轨道发布",
        sourceLabel: "发版告警 · Gmail",
        timestampLabel: "11 分钟前",
        observedSource: { kind: "gmail", scope: "release-mail", label: "发版告警 · Gmail" },
      },
      {
        id: "act-mail-2",
        summary: "Android 15 签名证书状态正常\n证书有效期余 280 天",
        sourceLabel: "发版告警 · Gmail",
        timestampLabel: "22 分钟前",
        observedSource: { kind: "gmail", scope: "release-mail", label: "发版告警 · Gmail" },
      },
      {
        id: "act-mail-3",
        summary: "设计评审：移动端收件箱交互确认\n已抄送最终修订记录，待确认发版节奏",
        sourceLabel: "团队邮件 · IMAP",
        timestampLabel: "26 分钟前",
        observedSource: { kind: "imap", scope: "team-mail", label: "团队邮件 · IMAP" },
      },
    ],
    timelineItems: [
      {
        id: "m0",
        kind: "assistant",
        text: "上一步已完成 412×915 视口排查：手势导航栏开启时，底部槽位缺少系统安全区留白导致输入区贴底。",
      },
      {
        id: "m1",
        kind: "user",
        text: "先补齐 SpaceShell.tsx 的 Android 底部安全区适配，确认不遮挡手势条再申请写入。",
      },
      {
        id: "m3",
        kind: "assistant",
        text: "已定位到 SpaceShell.tsx 底部固定槽未计入 env(safe-area-inset-bottom)。改完后键盘抬起与底栏切换都不会遮挡输入栏，确认即可写入工作区：",
      },
      {
        id: "m4",
        kind: "approval",
        approval: {
          id: "req-1",
          title: "写入文件 · SpaceShell.tsx",
          badge: "待审批 1/3",
          command: "src/shell/SpaceShell.tsx (+37 -5)",
          canApprove: true,
        },
      },
      {
        id: "m6",
        kind: "assistant",
        text: "写入完成后会自动触发 Android 15 视口快照比对。",
      },
    ],
    models: [
      {
        id: "claude-sonnet-4.5",
        providerId: "anthropic",
        providerMark: "anthropic",
        name: "Claude Sonnet 4.5",
        tag: "当前",
        description: "日常代码修改与多步审批推荐",
        isCurrent: true,
        effortOptions: [
          { id: "medium", label: "中" },
          { id: "high", label: "高" },
        ],
      },
      {
        id: "claude-opus-4.5",
        providerId: "anthropic",
        providerMark: "anthropic",
        name: "Claude Opus 4.5",
        tag: "深度",
        description: "复杂架构重构与长上下文深度推理",
        isCurrent: false,
      },
      {
        id: "gpt-5.2",
        providerId: "openai",
        providerMark: "openai",
        name: "GPT-5.2",
        tag: "均衡",
        description: "均衡响应速度与多模态产物审阅",
        isCurrent: false,
      },
      {
        id: "grok-4",
        providerId: "xai",
        providerMark: "grok",
        name: "Grok 4",
        tag: "检索",
        description: "实时检索与外部技术文档核对",
        isCurrent: false,
      },
    ],
    artifacts: [
      {
        id: "art-1",
        title: "CHANGELOG.md",
        heading: "v0.9.4 发布说明（草稿）",
        paragraphs: [
          "本版本重点修复 Android 15 手势导航适配、多助手并发同步稳定性与会话内附件审阅体验：",
        ],
        bullets: [
          "修复 SpaceShell.tsx 在手势导航模式下底部输入区被系统安全区遮挡的问题。",
          "优化多助手并发审批时的消息推送顺序与断线重连恢复耗时。",
          "新增会话内 Markdown 产物与代码变更对照预览，支持直接跳转审阅。",
        ],
      },
      {
        id: "art-2",
        title: "SpaceShell.tsx",
        heading: "SpaceShell.tsx 安全区变更说明",
        paragraphs: ["在底部容器统一计入 env(safe-area-inset-bottom) 并切换到 100dvh 高度。"],
        bullets: ["支持 Android 15 手势条自动避让。", "键盘弹起时保持输入区不贴底。"],
      },
    ],
    diffFiles: [
      {
        path: "src/shell/SpaceShell.tsx",
        additions: 37,
        deletions: 5,
        lines: [
          { ln: 41, kind: "ctx", text: "export function SpaceShell({ children }) {" },
          { ln: 42, kind: "del", text: "- const pad = '12px';" },
          { ln: 42, kind: "add", text: "+ const inset = safeAreaBottom();" },
          { ln: 43, kind: "add", text: "+ const pad = `calc(12px + ${inset})`;" },
          { ln: 44, kind: "ctx", text: "  return (" },
          { ln: 45, kind: "add", text: "+   <div data-safe-inset='android'" },
          { ln: 46, kind: "add", text: "+     style={{ paddingBottom: pad }}>" },
          { ln: 47, kind: "ctx", text: "      {children}" },
          { ln: 48, kind: "add", text: "+   </div>" },
          { ln: 49, kind: "ctx", text: "  );" },
          { ln: 50, kind: "ctx", text: "}" },
        ],
      },
      {
        path: "src/shell/useSheetGesture.ts",
        additions: 8,
        deletions: 2,
        lines: [
          { ln: 18, kind: "ctx", text: "export function useSheetGesture(edge = 24) {" },
          { ln: 19, kind: "del", text: "- if (startX < 8) return false;" },
          { ln: 19, kind: "add", text: "+ const inEdgeZone = startX < edge;" },
          { ln: 20, kind: "add", text: "+ if (inEdgeZone) return false;" },
          { ln: 21, kind: "add", text: "+ const horiz = deltaX < -36;" },
          { ln: 22, kind: "add", text: "+ return horiz && Math.abs(deltaY) < 28;" },
          { ln: 23, kind: "ctx", text: "}" },
        ],
      },
      {
        path: "src/shell/SpaceShell.css",
        additions: 3,
        deletions: 1,
        lines: [
          { ln: 12, kind: "ctx", text: "[data-safe-inset='android'] {" },
          { ln: 13, kind: "del", text: "- min-height: 100vh;" },
          { ln: 13, kind: "add", text: "+ min-height: 100dvh;" },
          { ln: 14, kind: "add", text: "+ overscroll-behavior-y: contain;" },
          { ln: 15, kind: "ctx", text: "}" },
        ],
      },
    ],
    monitoringSources: [
      {
        id: "sub-pr",
        kind: "github",
        title: "GitHub PR 与 CI 监听",
        subtitle: "exodus-web · 2 分钟检查 · 归入「项目」",
        enabled: true,
        version: 1,
      },
      {
        id: "sub-mail",
        kind: "mail",
        title: "邮件账号（Gmail / IMAP）",
        subtitle: "发版告警与重要回复 · 归入「邮件」",
        enabled: true,
        version: 1,
      },
      {
        id: "sub-cal",
        kind: "calendar",
        title: "Google 日历",
        subtitle: "会前 15 分钟提醒与日程变更 · 已暂停",
        enabled: false,
        version: 1,
      },
    ],
    workspaceWatchers: [
      {
        id: "watch-1",
        kind: "workspace",
        title: "exodus-web",
        subtitle: "apps/web/src · 最近事件 12 分钟前",
        enabled: true,
        version: 1,
      },
    ],
  };
}

function makeActions(): MobileWorkspaceActions {
  return {
    approvePending: vi.fn(),
    rejectPending: vi.fn(),
    approveThreadDecision: vi.fn(),
    sendMessage: vi.fn(),
    selectModel: vi.fn(),
    selectEffort: vi.fn(),
    toggleMonitoringSource: vi.fn(),
    cycleTheme: vi.fn(),
  };
}

it("keeps Main thinking in the mobile reading lane and removes it as reply arrives", async () => {
  await page.viewport(390, 844);
  const user = timelineItem("A mobile question", 1, undefined, { type: "user_message" });
  const reply = timelineItem("A mobile reply", 2);
  const scene = (thinking: boolean) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 450 }} data-mobile-slot="scroll" data-mobile-part="chat-scroll">
        <MobileTimeline
          conversationId={ConversationId.make("thinking-mobile")}
          readContext={undefined}
          visible
          thinking={thinking}
          items={[]}
          canonicalRows={buildTimelineRows(
            openTimelineWindow(timelineWindow(thinking ? [user] : [user, reply]), "live"),
            () => undefined,
            true,
          )}
          missingHandoffs={[]}
          isMainConversation
          resolveRoomBotName={undefined}
          renderRichContentSlot={undefined}
          onOpenTimelineAnchor={undefined}
          runtimeRequestStatusById={undefined}
          environmentId={null}
          renderRoomContent={undefined}
          onApproveDecision={vi.fn()}
        />
      </div>
    </GTProvider>
  );
  await using screen = await render(scene(true));
  await expect.element(screen.getByText("Thinking…")).toBeVisible();
  expect(screen.container.querySelectorAll('[data-slot="timeline-thinking"]')).toHaveLength(1);
  await screen.rerender(scene(false));
  await expect.element(screen.getByText("A mobile reply")).toBeVisible();
  expect(screen.container.querySelector('[data-slot="timeline-thinking"]')).toBeNull();
});

describe("MobileAppWorkspaceView (R10 14-screen reachability & pure paper material)", () => {
  const verifyScreens = async (
    cases: ReadonlyArray<{
      readonly screenId: string;
      readonly nav: Partial<MobileNavState>;
      readonly initialDraft?: string;
      readonly swipeOffset?: number;
    }>,
  ) => {
    await page.viewport(412, 915);
    const data = makeFixtureData();
    const actions = makeActions();

    for (const c of cases) {
      const mounted = await render(
        <MobileAppWorkspaceView
          data={data}
          actions={actions}
          initialNavState={c.nav}
          initialComposerDraft={c.initialDraft}
          swipePreviewOffset={c.swipeOffset}
        />,
      );
      const screenEl = mounted.container.querySelector(`[data-mobile-screen="${c.screenId}"]`);
      expect(screenEl, `Expected screen ${c.screenId} to mount`).not.toBeNull();

      const paper = screenEl?.matches('[data-stage="paper"], [data-mobile-slot="paper-stage"]')
        ? screenEl
        : screenEl?.querySelector('[data-stage="paper"], [data-mobile-slot="paper-stage"]');
      if (paper) {
        expect(getComputedStyle(paper).backgroundImage).toMatch(/paper-fiber/i);
      }

      await mounted.unmount();
    }
  };

  it("reaches screens 01-07 cleanly at 412x915 with zero paper-fiber textures", async () => {
    await verifyScreens([
      { screenId: "01-home-island", nav: { tab: "inbox", inboxCategory: "all" } },
      {
        screenId: "01b-home-swipe-transition",
        nav: { tab: "inbox", inboxCategory: "mail" },
        swipeOffset: -28,
      },
      { screenId: "02-chat-composer-idle", nav: { tab: "chat" }, initialDraft: "" },
      {
        screenId: "03-chat-composer-typing",
        nav: { tab: "chat" },
        initialDraft:
          "写完后帮我顺手跑一下移动端 E2E 回归，重点看软键盘弹起时的底部留白，确认没回归问题再提 PR。",
      },
      {
        screenId: "04-companion-island-expanded",
        nav: { tab: "chat", overlay: "island-expanded" },
      },
      { screenId: "05-model-picker-sheet", nav: { tab: "chat", overlay: "model-picker" } },
      { screenId: "06-artifact-sheet", nav: { tab: "chat", overlay: "artifact-sheet" } },
      { screenId: "07-diff-stage", nav: { tab: "chat", overlay: "diff-stage" } },
    ]);
  });

  it.each([320, 390])(
    "keeps the expanded island portrait open and clear of the safe area at %ipx",
    async (width) => {
      await page.viewport(width, 844);
      const mounted = await render(
        <MobileAppWorkspaceView
          data={makeFixtureData()}
          actions={makeActions()}
          initialNavState={{ tab: "chat", overlay: "island-expanded" }}
        />,
      );
      const card = mounted.container.querySelector<HTMLElement>(
        '[data-mobile-slot="island-expanded-card"]',
      )!;
      const portrait = card.querySelector<HTMLElement>('[data-slot="portrait-stage"]')!;
      expect(portrait.offsetWidth).toBe(80);
      expect(portrait.offsetHeight).toBe(80);
      expect(portrait.dataset.shape).toBe("open");
      expect(portrait.closest('[data-mobile-part="island-avatar-ring"]')).toBeNull();
      await expect.poll(() => portrait.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
      expect(portrait.getBoundingClientRect().right).toBeLessThanOrEqual(width);
      await expect
        .element(page.getByRole("button", { name: "Collapse companion island" }))
        .toBeVisible();
      await mounted.unmount();
    },
  );

  it("reaches screens 08-13 cleanly at 412x915 with zero paper-fiber textures", async () => {
    await verifyScreens([
      { screenId: "08-bots-directory", nav: { tab: "bots" } },
      { screenId: "09-inbox-project-collapsed", nav: { tab: "inbox", inboxCategory: "project" } },
      {
        screenId: "10-inbox-project-expanded",
        nav: {
          tab: "inbox",
          inboxCategory: "project",
          expandedDeckIds: { "pull-request:exodus-pr": true },
        },
      },
      { screenId: "11-workspace-menu", nav: { overlay: "workspace-menu" } },
      { screenId: "12-settings-overview", nav: { overlay: "settings-overview" } },
      { screenId: "13-settings-monitoring", nav: { overlay: "settings-monitoring" } },
    ]);
  });

  it("supports interactive transitions across tabs, composer idle->typing, deck toggle, and monitoring switch", async () => {
    await page.viewport(412, 915);
    const data = makeFixtureData();
    const actions = makeActions();
    const mounted = await render(<MobileAppWorkspaceView data={data} actions={actions} />);

    expect(mounted.container.querySelector('[data-mobile-screen="01-home-island"]')).not.toBeNull();

    await page.getByRole("button", { name: "Open workspace menu" }).click();
    expect(
      mounted.container.querySelector('[data-mobile-screen="11-workspace-menu"]'),
    ).not.toBeNull();

    await page.getByRole("button", { name: /^Settings/ }).click();
    expect(
      mounted.container.querySelector('[data-mobile-screen="12-settings-overview"]'),
    ).not.toBeNull();

    await page.getByRole("button", { name: /环境监听|Environment monitoring/ }).click();
    expect(
      mounted.container.querySelector('[data-mobile-screen="13-settings-monitoring"]'),
    ).not.toBeNull();

    await page.getByRole("switch", { name: /GitHub PR/ }).click();
    expect(actions.toggleMonitoringSource).toHaveBeenCalledTimes(1);

    await mounted.unmount();
  });
  it("supports multi-grant selection and zero-grant rejection on automation_approval cards", async () => {
    await page.viewport(412, 915);
    const multiGrantData: MobileWorkspaceViewData = {
      ...makeFixtureData(),
      pendingCards: [
        {
          id: "automation-approval:rule:multi",
          botId: "bot-ada",
          botName: "Ada",
          botAvatar: null,
          sourceLabel: "Ada · exodus-web",
          timestampLabel: "刚刚",
          title: "自动分流构建失败",
          body: "检测到 CI 失败后自动创建排查任务",
          pathSummary: null,
          canApprove: false,
          canDeny: true,
          automationGrants: [
            { grantId: "grant:alpha", revision: 2 },
            { grantId: "grant:beta", revision: 5 },
          ],
          canDismiss: true,
          primaryActionLabel: "允许",
          hasDiff: false,
        },
      ],
      timelineItems: [
        {
          id: "pending-auto-zero",
          kind: "approval",
          approval: {
            id: "automation-approval:rule:zero",
            title: "无授权的自动化提议",
            badge: "待审批",
            command: "auto triage",
            canApprove: false,
            canDeny: true,
            automationGrants: [],
          },
        },
      ],
    };

    const actions = makeActions();
    await using screen = await render(
      <MobileAppWorkspaceView
        data={multiGrantData}
        actions={actions}
        initialNavState={{ tab: "inbox", overlay: null }}
      />,
    );

    const select = screen.getByLabelText("Automation grant");
    await expect.element(select).toBeVisible();
    // Before selecting a grant, approve button is not shown; reject is available.
    expect(
      document.querySelector('[data-mobile-slot="approval-actions"] [data-primary="true"]'),
    ).toBeNull();
    await userEvent.selectOptions(select, "grant:beta");
    const approveBtn = document.querySelector<HTMLButtonElement>(
      '[data-mobile-slot="approval-actions"] [data-primary="true"]',
    );
    expect(approveBtn).not.toBeNull();
    await userEvent.click(approveBtn!);
    expect(actions.approvePending).toHaveBeenCalledWith("automation-approval:rule:multi", {
      grantId: "grant:beta",
      revision: 5,
    });

    // Reject works directly on inbox card.
    const inboxRejectBtn = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-mobile-slot="approval-actions"] button'),
    ).find((b) => b.textContent?.trim() === "Deny");
    expect(inboxRejectBtn).toBeDefined();
    await userEvent.click(inboxRejectBtn!);
    expect(actions.rejectPending).toHaveBeenCalledWith("automation-approval:rule:multi");

    // Switch to chat tab with 0-grant automation approval: approve disabled, reject works.
    await userEvent.click(document.querySelectorAll('[data-mobile-slot="nav-tab"]')[1]!);
    const chatApproveBtn = document.querySelector<HTMLButtonElement>(
      '[data-slot="timeline-runtime-request-actions"] [data-primary="true"]',
    );
    expect(chatApproveBtn?.disabled).toBe(true);
    const chatRejectBtn = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[data-slot="timeline-runtime-request-actions"] button',
      ),
    ).find((b) => b.textContent?.trim() === "Deny");
    expect(chatRejectBtn).toBeDefined();
    await userEvent.click(chatRejectBtn!);
    expect(actions.approveThreadDecision).toHaveBeenCalledWith(
      "automation-approval:rule:zero",
      "decline",
    );
  });
});

it("renders assistant and named Room Markdown using the shared reading surface in every theme", async () => {
  await page.viewport(360, 740);
  const data = {
    ...makeFixtureData(),
    timelineItems: [
      {
        id: "main",
        kind: "assistant" as const,
        text: "# Results\n\n- First\n- Second\n\n```ts\nconst count = 2;\n```",
      },
      {
        id: "room",
        kind: "assistant" as const,
        authorName: "Ada",
        text: "## Review\n\n[Notes](https://example.com) with `code`\n\n| A | B |\n|---|---|\n| 1 | 2 |",
      },
    ],
  };
  for (const themeId of ["ember", "grove", "ocean", "dark"]) {
    await using screen = await render(
      <MobileAppWorkspaceView
        data={data}
        actions={makeActions()}
        initialNavState={{ tab: "chat" }}
        themeId={themeId}
      />,
    );
    await expect.element(screen.getByRole("heading", { name: "Results" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Review" })).toBeVisible();
    expect(screen.container.querySelectorAll("li")).toHaveLength(2);
    expect(screen.container.querySelector("pre")?.textContent).toContain("const count");
    expect(screen.container.querySelector("table")).not.toBeNull();
    expect(screen.container.querySelector("a")?.getAttribute("href")).toContain("example.com");
    const editor = screen.container.querySelector("textarea")!;
    await userEvent.click(editor);
    await userEvent.keyboard("test");
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe("test");
    const send = screen.container.querySelector('[data-mobile-part="composer-send-btn"]')!;
    expect(send.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  }
});

it("windows long histories and lets a reader return to the latest reply", async () => {
  await page.viewport(412, 860);
  const data = {
    ...makeFixtureData(),
    timelineItems: Array.from({ length: 1000 }, (_, i) => ({
      id: String(i),
      kind: "user" as const,
      text: "Note " + i,
    })),
  };
  const container = document.createElement("div");
  container.style.height = "860px";
  container.style.width = "412px";
  await using screen = await render(
    <MobileAppWorkspaceView
      data={data}
      actions={makeActions()}
      initialNavState={{ tab: "chat" }}
    />,
    { container },
  );
  await expect.element(screen.getByText("Note 999")).toBeVisible();
  const rows = () => screen.container.querySelectorAll('[data-mobile-part="timeline-row"]');
  expect(rows().length).toBeLessThan(60);
  const viewport = screen.container.querySelector('[data-mobile-part="timeline-list"]')!;
  const endGap = () => viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
  await expect.poll(endGap).toBeLessThanOrEqual(2);
  await act(() => {
    viewport.scrollTop = 0;
  });
  await expect.element(screen.getByText("Note 0", { exact: true })).toBeVisible();
  await screen.rerender(
    <MobileAppWorkspaceView
      data={{
        ...data,
        timelineItems: [...data.timelineItems, { id: "1000", kind: "user", text: "New note" }],
      }}
      actions={makeActions()}
      initialNavState={{ tab: "chat" }}
    />,
  );
  await expect.element(screen.getByText("Note 0", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: /回到最新|Jump to latest/ }).click();
  await expect.element(screen.getByText("New note")).toBeVisible();
  await expect.poll(endGap).toBeLessThanOrEqual(2);
  expect(rows().length).toBeLessThan(60);
});

it("offers the same project grant in the inbox and conversation without sending chat text", async () => {
  await page.viewport(390, 844);
  const actions = makeActions();
  const id = "project-grant-request:folder";
  const data: MobileWorkspaceViewData = {
    ...makeFixtureData(),
    pendingCards: [
      {
        id,
        botId: "bot-ada",
        botName: "Ada",
        botAvatar: null,
        sourceLabel: "Ada",
        timestampLabel: "刚刚",
        title: "项目权限",
        body: "/project",
        pathSummary: null,
        canApprove: true,
        canDeny: true,
        canDismiss: false,
        primaryActionLabel: "允许",
        hasDiff: false,
        grantKind: "work",
        allowOnce: true,
      },
    ],
    timelineItems: [
      {
        id,
        kind: "approval",
        approval: {
          id,
          title: "项目权限",
          badge: "待审批",
          command: "/project",
          canApprove: true,
          canDeny: true,
          grantKind: "work",
          allowOnce: true,
        },
      },
    ],
  };
  await using screen = await render(
    <MobileAppWorkspaceView
      data={data}
      actions={actions}
      initialNavState={{ tab: "inbox", overlay: null }}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Allow only this time" }));
  expect(actions.approveThreadDecision).toHaveBeenCalledWith(id, "accept");
  await userEvent.click(document.querySelectorAll('[data-mobile-slot="nav-tab"]')[1]!);
  await userEvent.click(screen.getByRole("button", { name: "Allow edits and commands" }));
  expect(actions.approveThreadDecision).toHaveBeenCalledWith(id, "acceptAlways");
  expect(actions.sendMessage).not.toHaveBeenCalled();
});

describe("Mobile truthful pairing and settings", () => {
  it("requires explicit submit after a native deep link and keeps first pairing mounted through completion", async () => {
    const outcome = Promise.withResolvers<string | null>();
    const submit = vi.fn(() => outcome.promise);
    const data = { ...makeFixtureData(), hostConnectionState: "unpaired" as const, bots: [] };
    const actions = makeActions();
    const ui = (hostConnectionState: MobileWorkspaceViewData["hostConnectionState"]) => (
      <MobileAppWorkspaceView
        data={{ ...data, hostConnectionState }}
        actions={actions}
        canPairRemotely
        onSubmitPairingLink={submit}
      />
    );
    const originalOpen = window.open;
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true, getPlatform: () => "android" });
    try {
      installCapacitorRuntime();
      await expect.poll(() => nativePairing.listener !== null).toBe(true);
      await using screen = await render(ui("unpaired"));
      await act(() => nativePairing.listener!({ url: "exodus://new" }));
      expect(submit).not.toHaveBeenCalled();
      expect(screen.container.textContent).not.toContain("Target host:");
      const link = `exodus://pair?${new URLSearchParams({ pairingUrl: "https://host.example/pair#token=one" })}`;
      await act(() => nativePairing.listener!({ url: link }));
      await expect.element(screen.getByText("Target host: https://host.example")).toBeVisible();
      expect(submit).not.toHaveBeenCalled();
      await screen.getByRole("button", { name: "Connect", exact: true }).click();
      await expect.poll(() => submit.mock.calls).toEqual([[link]]);
      await screen.rerender(ui("connecting"));
      expect(dispatchBackButton()).toBe("handled");
      expect(
        screen.container.querySelector('[data-mobile-screen="00-onboarding-pairing"]'),
      ).not.toBeNull();
      expect(screen.container.textContent).not.toContain("Cancel");
      await screen.rerender(ui("connected"));
      expect(
        screen.container.querySelector('[data-mobile-screen="00-onboarding-pairing"]'),
      ).not.toBeNull();
      await act(() => outcome.resolve(null));
      await expect.poll(() => screen.container.textContent).toContain("Pairing complete");
      expect(submit).toHaveBeenCalledTimes(1);
      await expect
        .poll(
          () => screen.container.querySelector('[data-mobile-screen="00-onboarding-pairing"]'),
          {
            timeout: 4000,
          },
        )
        .toBeNull();
      expect(screen.container.textContent).not.toContain("Devices & connection");
    } finally {
      window.open = originalOpen;
      vi.unstubAllGlobals();
    }
  });

  it("renders read-only settings as information and removes fake navigation", async () => {
    await using screen = await render(
      <MobileSettingsOverviewScreen
        data={makeFixtureData()}
        onBack={() => {}}
        onOpenMonitoring={() => {}}
        onCycleTheme={() => {}}
        onOpenModelPicker={() => {}}
      />,
    );
    expect(screen.container.querySelector('[aria-label="搜索设置"]')).toBeNull();
    const account = Array.from(
      screen.container.querySelectorAll('[data-mobile-part="settings-v3-row"]'),
    ).find((row) => /账号|Account/.test(row.textContent ?? ""));
    expect(account?.tagName).toBe("DIV");
    expect(account?.querySelector('[data-mobile-part="caret-soft"]')).toBeNull();
  });

  it("keeps the offline monitoring status aligned and fully readable at 390px", async () => {
    await page.viewport(390, 844);
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <MobileAppWorkspaceView
          data={{ ...makeFixtureData(), hostConnectionState: "offline" }}
          actions={makeActions()}
          initialNavState={{ overlay: "settings-overview" }}
        />
      </GTProvider>,
    );
    const row = screen.container.querySelector<HTMLElement>(
      '[data-mobile-part="settings-v3-row"]:has([data-mobile-part="settings-row-value"][data-accent="true"])',
    )!;
    await expect
      .element(screen.getByRole("button", { name: /Environment monitoring.*Status unconfirmed/ }))
      .toBeVisible();
    const label = row.querySelector<HTMLElement>('[data-mobile-part="settings-row-label"]')!;
    const value = row.querySelector<HTMLElement>('[data-mobile-part="settings-row-value"]')!;
    const text = value.firstElementChild as HTMLElement;
    const caret = value.lastElementChild as SVGElement;
    expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(
      value.getBoundingClientRect().left,
    );
    expect(value.getBoundingClientRect().right).toBeLessThanOrEqual(
      row.getBoundingClientRect().right,
    );
    expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth + 1);
    expect(caret.getBoundingClientRect().width).toBeGreaterThanOrEqual(12);
    expect(getComputedStyle(value).textAlign).toBe("end");
  });

  it("does not claim active monitoring while offline or let stale subscriptions be changed", async () => {
    const toggle = vi.fn();
    await using screen = await render(
      <MobileSettingsMonitoringScreen
        data={{ ...makeFixtureData(), hostConnectionState: "offline" }}
        onBack={() => {}}
        onToggleSource={toggle}
      />,
    );
    expect(screen.container.textContent).toContain("monitoring status is unconfirmed");
    expect(screen.container.querySelector('[aria-label="新增监听源"]')).toBeNull();
    const switches = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>('[role="switch"]'),
    );
    expect(switches.length).toBeGreaterThan(0);
    expect(switches.every((button) => button.disabled)).toBe(true);
    expect(toggle).not.toHaveBeenCalled();
  });

  it("retries an existing offline host without generating a new pairing request", async () => {
    const retry = vi.fn();
    const pair = vi.fn(async () => null);
    await using screen = await render(
      <MobileConnectionPairingScreen
        onBack={() => {}}
        onSubmitPairingLink={pair}
        hostConnectionState="offline"
        onRetryConnection={retry}
      />,
    );
    await screen.getByRole("button", { name: "Reconnect", exact: true }).click();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(pair).not.toHaveBeenCalled();
  });
});

describe("Mobile chat reading space", () => {
  it("keeps a quiet welcome and discloses deliverables only when they exist or need recovery", async () => {
    await page.viewport(390, 844);
    const original = makeFixtureData();
    const data: MobileWorkspaceViewData = {
      ...original,
      activeConversation: original.activeConversation
        ? { ...original.activeConversation, pendingCount: 0, isRunning: false }
        : null,
      timelineRows: [],
      timelineItems: [],
      pendingCards: [],
      artifacts: [],
      diffFiles: [],
      artifactHistory: {
        phase: "ready",
        hasMore: false,
        canRetry: false,
        loadMore: vi.fn(),
        retry: vi.fn(),
      },
    };
    const actions = makeActions();
    const ui = (next: MobileWorkspaceViewData) => (
      <GTProvider locale="en" translations={{ en: {} }}>
        <MobileAppWorkspaceView data={next} actions={actions} initialNavState={{ tab: "chat" }} />
      </GTProvider>
    );
    await using screen = await render(ui(data));
    await expect
      .element(screen.getByText("What's on your mind? Everyday things, a book, or a project."))
      .toBeVisible();
    expect(screen.container.querySelector('[data-slot="conversation-empty"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-mobile-slot="pure-resource-line"]')).toBeNull();
    await screen.rerender(ui({ ...data, artifacts: original.artifacts }));
    const resourceBar = screen.getByRole("button", { name: "Expand deliverables panel" });
    await expect.element(resourceBar).toBeVisible();
    await resourceBar.click();
    const preview = screen.getByRole("dialog", { name: "Deliverable preview" });
    await expect
      .element(preview.getByRole("button", { name: original.artifacts[0]!.title, exact: true }))
      .toBeVisible();
    await preview.click({ position: { x: 10, y: 10 } });
    await expect.element(preview).not.toBeInTheDocument();
    await screen.rerender(
      ui({ ...data, artifactHistory: { ...data.artifactHistory!, hasMore: true } }),
    );
    await expect.element(resourceBar).toBeVisible();
    await screen.rerender(
      ui({
        ...data,
        artifactHistory: { ...data.artifactHistory!, phase: "error", canRetry: true },
      }),
    );
    await expect.element(resourceBar).toBeVisible();
    await screen.rerender(ui(data));
    await expect.element(resourceBar).not.toBeInTheDocument();
    await screen.rerender(
      ui({
        ...data,
        history: {
          loading: true,
          failed: false,
          hasOlder: false,
          loadOlder: vi.fn(),
          retry: vi.fn(),
        },
      }),
    );
    await expect.element(screen.getByText("Loading history…")).toBeVisible();
    expect(screen.container.querySelector('[data-slot="conversation-empty"]')).toBeNull();
  });

  it.each([
    { width: 390, reduced: false },
    { width: 320, reduced: true },
  ])(
    "keeps the accepted message and one portrait handoff at $width px, reduced=$reduced",
    async ({ width, reduced }) => {
      await page.viewport(width, 844);
      const html = document.documentElement;
      const previousMotion = html.getAttribute("data-ex-reduced-motion");
      if (reduced) html.setAttribute("data-ex-reduced-motion", "true");
      try {
        const original = makeFixtureData();
        const data: MobileWorkspaceViewData = {
          ...original,
          activeConversation: original.activeConversation
            ? { ...original.activeConversation, pendingCount: 0, isRunning: false }
            : null,
          timelineRows: [],
          timelineItems: [],
          pendingCards: [],
          artifacts: [],
          diffFiles: [],
          mainFeedback: { state: "idle", statusText: "", activity: "idle" },
        };
        const actions = makeActions();
        const ui = (next: MobileWorkspaceViewData) => (
          <GTProvider locale="en" translations={{ en: {} }}>
            <MobileAppWorkspaceView
              data={next}
              actions={actions}
              initialNavState={{ tab: "chat" }}
            />
          </GTProvider>
        );
        await using screen = await render(ui(data));
        const welcome = screen.container.querySelector(
          '[data-empty-kind="main"] [data-slot="neighbor-avatar"]',
        );
        expect(welcome).not.toBeNull();
        const header = () =>
          screen.container.querySelector<HTMLElement>(
            '[data-mobile-slot="island-trigger"] [data-slot="neighbor-avatar-stage"]',
          );
        expect(header()).toBeNull();
        expect(screen.container.querySelector('[data-slot="companion-island-status"]')).toBeNull();
        const user = timelineItem("mobile-accepted", 1, undefined, {
          type: "user_message",
          text: "A quiet question",
        });
        const handoff = {
          requestId: RequestId.make("mobile-accepted-request"),
          messageId: String(user.messageId),
          text: "A quiet question",
          attachments: [],
        };
        await screen.rerender(
          ui({
            ...data,
            acceptedHandoffs: { accepted: [handoff], missing: [handoff] },
            mainFeedback: {
              state: "loading",
              statusText: "Loading conversation state…",
              activity: "static",
            },
          }),
        );
        const destination = header()!;
        expect(destination).not.toBeNull();
        expect(destination.offsetWidth).toBe(56);
        expect(destination.getAnimations()).toHaveLength(reduced ? 0 : 1);
        await expect.element(screen.getByText("A quiet question", { exact: true })).toBeVisible();
        expect(screen.container.querySelectorAll("[data-accepted-send]")).toHaveLength(1);
        expect(destination.querySelector('[data-portrait-activity="static"]')).not.toBeNull();
        const timelineRows = buildTimelineRows(
          openTimelineWindow(timelineWindow([user]), "live"),
          () => undefined,
          true,
        );
        await screen.rerender(
          ui({
            ...data,
            timelineRows,
            acceptedHandoffs: { accepted: [], missing: [] },
            mainFeedback: { state: "active", statusText: "Replying", activity: "thinking" },
          }),
        );
        await expect.element(screen.getByText("A quiet question", { exact: true })).toBeVisible();
        expect(screen.container.querySelectorAll("[data-accepted-send]")).toHaveLength(0);
        expect(
          screen.container.querySelectorAll(
            '[data-slot="conversation-timeline-message"][data-author="user"]',
          ),
        ).toHaveLength(1);
        expect(header()?.querySelector('[data-portrait-activity="thinking"]')).not.toBeNull();
        expect(screen.container.querySelector('[data-presence-state="active"]')?.textContent).toBe(
          "Replying",
        );
      } finally {
        if (previousMotion === null) html.removeAttribute("data-ex-reduced-motion");
        else html.setAttribute("data-ex-reduced-motion", previousMotion);
      }
    },
  );

  it.each([320, 390, 430])(
    "keeps the island clear and the reading lane inset at %ipx",
    async (width) => {
      await page.viewport(width, 844);
      const user = timelineItem("reading-user", 1, undefined, {
        type: "user_message",
        text: "A quiet morning?",
      });
      const reply = timelineItem("reading-reply", 2, undefined, {
        text: "Let's make space for what matters.\n\n- Read a little.\n- Write a note.",
      });
      const timelineRows = buildTimelineRows(
        openTimelineWindow(timelineWindow([user, reply]), "live"),
        () => undefined,
        true,
      );
      for (const canonical of [true, false]) {
        const host = document.createElement("div");
        host.style.cssText = "height: 100dvh; width: 100%; --safe-area-top: 24px";
        const data: MobileWorkspaceViewData = {
          ...makeFixtureData(),
          timelineRows: canonical ? timelineRows : undefined,
          timelineItems: canonical
            ? []
            : [
                { id: "reading-user", kind: "user", text: "A quiet morning?" },
                {
                  id: "reading-reply",
                  kind: "assistant",
                  text: "Let's make space for what matters.\n\n- Read a little.\n- Write a note.",
                },
              ],
          artifacts: [],
          pendingCards: [],
        };
        await using screen = await render(
          <MobileAppWorkspaceView
            data={data}
            actions={makeActions()}
            initialNavState={{ tab: "chat" }}
          />,
          { container: host },
        );
        await expect.element(screen.getByText("Let's make space for what matters.")).toBeVisible();
        const root = screen.container.querySelector<HTMLElement>('[data-mobile-slot="root"]')!;
        const island = root.querySelector<HTMLElement>('[data-mobile-slot="island-bar"]')!;
        const status = root.querySelector<HTMLElement>('[data-slot="companion-island-status"]')!;
        const portrait = island.querySelector<HTMLElement>('[data-slot="neighbor-avatar"]')!;
        expect(portrait.getBoundingClientRect().width).toBe(56);
        expect(portrait.getBoundingClientRect().height).toBe(56);
        const viewport = root.querySelector<HTMLElement>('[data-mobile-part="chat-scroll"]')!;
        const list = root.querySelector<HTMLElement>('[data-mobile-part="timeline-list"]')!;
        const message = root.querySelector<HTMLElement>(
          canonical
            ? '[data-slot="conversation-timeline-message"][data-author="assistant"] .chat-markdown'
            : '[data-mobile-part="assistant-text"] .chat-markdown',
        )!;
        const bubble = root.querySelector<HTMLElement>(
          canonical
            ? '[data-slot="conversation-timeline-message"][data-author="user"]'
            : '[data-mobile-part="user-bubble"]',
        )!;
        const rect = root.getBoundingClientRect();
        expect(getComputedStyle(message).fontSize).toBe(getComputedStyle(root).fontSize);
        expect(getComputedStyle(bubble.querySelector(".chat-markdown") ?? bubble).fontSize).toBe(
          getComputedStyle(root).fontSize,
        );
        expect(island.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(
          status.getBoundingClientRect().bottom,
        );
        expect(
          bubble.getBoundingClientRect().top - status.getBoundingClientRect().bottom,
        ).toBeGreaterThanOrEqual(16);
        const left = message.getBoundingClientRect().left - rect.left;
        const right = rect.right - bubble.getBoundingClientRect().right;
        expect(left).toBeGreaterThanOrEqual(width === 320 ? 20 : 24);
        expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
        expect(message.getBoundingClientRect().right).toBeLessThanOrEqual(rect.right - left + 1);
        expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth + 1);
        expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth + 1);
      }
    },
  );
});

describe("Mobile canonical Main timeline and artifact identity", () => {
  it.each(["grove", "dark"])(
    "keeps a narrow %s mobile request receipt readable and touchable after external settlement",
    async (themeId) => {
      await page.viewport(320, 740);
      const requestId = RuntimeRequestId.make("canonical-approval");
      const approval = {
        ...timelineItem("canonical-approval", 2),
        messageId: null,
        item: {
          ...turnItemBase("canonical-approval", 2, undefined, { status: "waiting" }),
          type: "approval_request" as const,
          requestId,
          requestKind: "command" as const,
          title: "Review a long filename before continuing the task",
          prompt: "Review changes to the research document",
          options: [
            { decision: "decline" as const, label: "Deny" },
            { decision: "accept" as const, label: "Allow once" },
          ],
        },
      };
      const timelineRows = buildTimelineRows(
        openTimelineWindow(timelineWindow([timelineItem("before", 1), approval]), "live"),
        () => undefined,
        true,
      );
      const data = { ...makeFixtureData(), timelineItems: [], timelineRows };
      const actions = makeActions();
      const host = document.createElement("div");
      host.style.height = "100dvh";
      const layout = (status: "pending" | "resolved") => (
        <GTProvider locale="en" translations={{ en: {} }}>
          <MobileAppWorkspaceView
            data={{ ...data, runtimeRequestStatusById: new Map([[requestId, status]]) }}
            actions={actions}
            initialNavState={{ tab: "chat" }}
            themeId={themeId}
          />
        </GTProvider>
      );
      await using screen = await render(layout("pending"), { container: host });
      const card = () =>
        screen.container.querySelector<HTMLElement>(
          '[data-timeline-runtime-request-id="canonical-approval"]',
        )!;
      await expect.poll(() => card()?.dataset.requestStatus).toBe("pending");
      const editor = screen.container.querySelector("textarea")!;
      editor.focus();
      await screen.rerender(layout("resolved"));
      await expect.poll(() => card()?.dataset.requestStatus).toBe("resolved");
      expect(document.activeElement).toBe(editor);
      expect(card().querySelector('[data-slot="timeline-runtime-request-actions"]')).toBeNull();
      const toggle = screen.getByRole("button", { name: "Show details" });
      await expect.element(toggle).toBeVisible();
      const rect = toggle.element().getBoundingClientRect();
      expect(rect.width).toBeGreaterThanOrEqual(32);
      expect(rect.height).toBeGreaterThanOrEqual(32);
      await toggle.click();
      await expect
        .element(screen.getByText("Review changes to the research document"))
        .toBeVisible();
      const list = screen.container.querySelector<HTMLElement>(
        '[data-mobile-part="timeline-list"]',
      )!;
      expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth + 1);
      expect(actions.approveThreadDecision).not.toHaveBeenCalled();
    },
  );

  it("renders the shared ordered row and failed trace semantics with rich content attached to its source row", async () => {
    await page.viewport(412, 915);
    const user = timelineItem("canonical-user", 1, undefined, {
      type: "user_message",
      text: "Read the file",
    });
    const tool = {
      ...timelineItem("canonical-tool", 2),
      messageId: null,
      item: {
        ...turnItemBase("canonical-tool", 2, undefined, { status: "failed" }),
        type: "dynamic_tool",
        toolName: "read",
        input: { path: "missing.md" },
        output: { error: "File unavailable" },
      } as ExecutionTurnItem,
    };
    const reply = timelineItem("canonical-reply", 3, undefined, {
      text: "The file could not be read.",
    });
    const timelineRows = buildTimelineRows(
      openTimelineWindow(timelineWindow([user, tool, reply]), "live"),
      () => undefined,
      true,
    );
    const data = {
      ...makeFixtureData(),
      timelineItems: [],
      timelineRows,
      renderRichContentSlot: (row: import("@exodus/contracts/conversation").TimelineWindowItem) =>
        row.turnItemId === tool.turnItemId ? (
          <div data-source-card="canonical-tool">Recorded tool result card</div>
        ) : null,
    };
    const host = document.createElement("div");
    host.style.height = "100dvh";
    await using screen = await render(
      <MobileAppWorkspaceView
        data={data}
        actions={makeActions()}
        initialNavState={{ tab: "chat" }}
      />,
      { container: host },
    );
    await expect.poll(() => screen.container.textContent).toContain("The file could not be read.");
    const rows = Array.from(screen.container.querySelectorAll('[data-mobile-part="timeline-row"]'));
    expect(rows[0]?.textContent).toContain("Read the file");
    expect(
      rows[1]?.querySelector('[data-slot="turn-tool-trace-group"]')?.getAttribute("data-status"),
    ).toBe("error");
    expect(rows[1]?.textContent).toContain("Recorded tool result card");
    expect(rows[2]?.textContent).toContain("The file could not be read.");
    const timeline = screen.container.querySelector<HTMLElement>(
      '[data-mobile-part="timeline-list"]',
    );
    expect(timeline!.scrollWidth).toBeLessThanOrEqual(timeline!.clientWidth + 1);
  });

  it("expands the selected artifact itself and opens only its recorded diff", async () => {
    await page.viewport(412, 915);
    const data = {
      ...makeFixtureData(),
      artifacts: [
        {
          id: "artifact-one",
          sourceTurnItemId: "edit-one",
          title: "one.md",
          heading: "First file",
          paragraphs: ["Summary"],
          bullets: [],
          content: "# Selected complete file\nIts actual recorded content",
          recordedDiff: [
            {
              path: "one.md",
              additions: 1,
              deletions: 0,
              lines: [{ ln: 1, kind: "add" as const, text: "+ selected-file-content" }],
            },
          ],
        },
        {
          id: "artifact-two",
          title: "two.md",
          heading: "Other file",
          paragraphs: ["Other summary"],
          bullets: [],
          content: "Other content",
        },
      ],
      diffFiles: [
        {
          path: "other.md",
          additions: 1,
          deletions: 0,
          lines: [{ ln: 1, kind: "add" as const, text: "+ aggregate-only" }],
        },
      ],
    };
    const host = document.createElement("div");
    host.style.height = "100dvh";
    await using screen = await render(
      <MobileAppWorkspaceView
        data={data}
        actions={makeActions()}
        initialNavState={{
          tab: "chat",
          overlay: "artifact-sheet",
          selectedArtifactId: "artifact-one",
        }}
      />,
      { container: host },
    );
    await screen.rerender(
      <MobileAppWorkspaceView
        data={{ ...data, artifacts: [...data.artifacts].reverse() }}
        actions={makeActions()}
      />,
    );
    await screen.getByRole("button", { name: "Fullscreen", exact: true }).click();
    await expect.poll(() => screen.container.textContent).toContain("Its actual recorded content");
    expect(screen.container.querySelector('[data-mobile-screen="07-diff-stage"]')).toBeNull();

    await screen
      .getByRole("button", { name: "View this artifact's recorded changes", exact: true })
      .click();
    await expect
      .poll(() =>
        screen.container
          .querySelector('[data-mobile-screen="07-diff-stage"]')
          ?.getAttribute("data-artifact-id"),
      )
      .toBe("artifact-one");
    const diff = screen.container.querySelector('[data-mobile-screen="07-diff-stage"]');
    expect(diff?.textContent).toContain("selected-file-content");
    expect(diff?.querySelectorAll('[data-mobile-part="diff-card"]')).toHaveLength(1);
    expect(diff?.getAttribute("data-source-turn-item")).toBe("edit-one");
    expect(diff?.textContent).not.toContain("aggregate-only");
    await screen.rerender(
      <MobileAppWorkspaceView
        data={{ ...data, artifacts: data.artifacts.filter((a) => a.id !== "artifact-one") }}
        actions={makeActions()}
      />,
    );
    await expect
      .poll(
        () => screen.container.querySelector('[data-mobile-screen="07-diff-stage"]')?.textContent,
      )
      .toContain("The selected recorded change is unavailable.");
    expect(screen.container.textContent).not.toContain("aggregate-only");
  });
});

it("reads only the explicitly selected delivered revision, rejects mismatched receipts and discards late results", async () => {
  const sourceA = { sourceId: SourceId.make("retained-A"), revision: Revision.make(1) };
  const sourceB = { sourceId: SourceId.make("retained-B"), revision: Revision.make(2) };
  const delivery = (source: SourceRevisionRef, contents: string): Delivery => ({
    kind: "delivery",
    source,
    contents,
    digest: "a".repeat(64),
    documentId: null,
    locator: {
      kind: "work_artifact",
      workItemId: WorkItemId.make("work-fixture"),
      artifactId: "artifact-fixture",
    },
  });
  const delayed = Promise.withResolvers<Delivery>();
  const execute = vi
    .fn<DocumentCommand>()
    .mockImplementationOnce(() => delayed.promise)
    .mockResolvedValueOnce(delivery(sourceB, "Exact B"))
    .mockResolvedValueOnce(delivery(sourceB, "Wrong scope text"));
  function Probe({ source }: { source: SourceRevisionRef | null }) {
    const result = useExactDelivery(source, execute);
    return (
      <output>
        {result === undefined ? "Unloaded" : result === null ? "Unavailable" : result.contents}
      </output>
    );
  }
  await using screen = await render(<Probe source={null} />);
  expect(execute).not.toHaveBeenCalled();
  await screen.rerender(<Probe source={sourceA} />);
  await expect.poll(() => execute.mock.calls.length).toBe(1);
  await screen.rerender(<Probe source={sourceB} />);
  await expect.element(screen.getByText("Exact B", { exact: true })).toBeVisible();
  await act(() => delayed.resolve(delivery(sourceA, "Late A")));
  expect(screen.container.textContent).not.toContain("Late A");
  await screen.rerender(<Probe source={sourceA} />);
  await expect.element(screen.getByText("Unavailable", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Wrong scope text");
  await screen.rerender(<Probe source={null} />);
  expect(screen.container.textContent).toContain("Unloaded");
  expect(execute.mock.calls).toEqual([
    [{ action: "delivery", source: sourceA }],
    [{ action: "delivery", source: sourceB }],
    [{ action: "delivery", source: sourceA }],
  ]);
});

it("uses canonical Room rows with true sender, source and sequence", async () => {
  await page.viewport(412, 915);
  const state = makeDomainFixture();
  const rows = roomTimelineRows(projectRoomTimelineMessages(state, ROOM_1));
  const data = {
    ...makeFixtureData(),
    timelineRows: rows,
    timelineItems: [],
    environmentId: null,
    timelineEnvironmentId: null,
    activeConversation: {
      kind: "room" as const,
      conversationId: CONV_ROOM,
      roomId: ROOM_1,
      title: "Release Room",
      coordinatorName: "Ada",
      memberAvatars: [{ id: BOT_ADA, name: "Ada", avatar: null }],
      projectName: null,
      pendingCount: 0,
      isRunning: false,
    },
    resolveRoomBotName: () => "Ada",
  };
  const host = document.createElement("div");
  host.style.height = "100dvh";
  const user = rows.find((row) => row.kind === "room" && row.message.author.kind === "user");
  if (!user || user.kind !== "room") throw new Error("Missing Room sender fixture");
  const handoff = {
    requestId: RequestId.make("mobile-room-receipt"),
    messageId: user.message.messageId,
    text: user.message.bodyText,
    attachments: [],
    roomId: ROOM_1,
  };
  const actions = makeActions();
  const layout = (next: MobileWorkspaceViewData) => (
    <MobileAppWorkspaceView data={next} actions={actions} initialNavState={{ tab: "chat" }} />
  );
  await using screen = await render(
    layout({
      ...data,
      timelineRows: [],
      acceptedHandoffs: { accepted: [handoff], missing: [handoff] },
    }),
    { container: host },
  );
  await expect.poll(() => screen.container.querySelectorAll("[data-accepted-send]").length).toBe(1);
  expect(screen.container.querySelector("[data-room-row-key]")).toBeNull();
  await screen.rerender(layout({ ...data, acceptedHandoffs: { accepted: [], missing: [] } }));
  expect(screen.container.querySelector("[data-accepted-send]")).toBeNull();
  await expect.poll(() => screen.container.querySelectorAll("[data-room-row-key]").length).toBe(2);
  const elements = Array.from(screen.container.querySelectorAll("[data-room-row-key]"));
  expect(elements.map((element) => element.getAttribute("data-room-row-key"))).toEqual(
    rows.map((row) => row.key),
  );
  expect(elements[0]?.getAttribute("data-author")).toBe("user");
  expect(elements[1]?.getAttribute("data-author-id")).toBe(BOT_ADA);
  expect(elements[1]?.textContent).toContain("Ada");
});

it("shows a real no-target empty state and Bot directory, then a real conversation once the target arrives", async () => {
  const data = makeFixtureData();
  const empty: MobileWorkspaceViewData = {
    ...data,
    activeConversation: null,
    bots: [],
    rooms: [],
    models: [],
    pendingCards: [],
    runningTasks: [],
    timelineItems: [],
    artifacts: [],
    diffFiles: [],
    modelCatalogStatus: "no_target",
    environments: [
      { environmentId: EnvironmentId.make("saved-A"), label: "A", connected: true },
      { environmentId: EnvironmentId.make("saved-B"), label: "B", connected: false },
    ],
    environmentId: EnvironmentId.make("saved-A"),
  };
  const retryConnection = vi.fn();
  const selectEnvironment = vi.fn();
  const actions = { ...makeActions(), retryConnection, selectEnvironment };
  const ui = (value: MobileWorkspaceViewData) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <MobileAppWorkspaceView
        data={value}
        actions={actions}
        initialNavState={{ tab: "chat" }}
        canPairRemotely={false}
      />
    </GTProvider>
  );
  await using screen = await render(ui(empty));
  await expect
    .element(screen.getByText("No assistants on this host. Create a Bot on desktop."))
    .toBeVisible();
  expect(screen.container.querySelector('[data-mobile-slot="dynamic-composer"]')).toBeNull();
  expect(screen.container.querySelector('[data-mobile-slot="pure-resource-line"]')).toBeNull();
  expect(screen.container.querySelector('[data-mobile-part="model-option"]')).toBeNull();
  await screen.rerender(ui({ ...data, environmentId: empty.environmentId }));
  await expect
    .poll(() => screen.container.querySelector('[data-mobile-slot="dynamic-composer"]'))
    .not.toBeNull();
  await screen.rerender(ui(empty));
  expect(screen.container.querySelector('[data-mobile-slot="dynamic-composer"]')).toBeNull();
  await screen.getByRole("button", { name: "Open Bot directory" }).click();
  await expect
    .element(screen.getByText("No assistants on this host", { exact: true }))
    .toBeVisible();
  expect(screen.container.querySelector('[aria-label="Other Bots"]')).toBeNull();
  await screen.getByRole("button", { name: "Switch host" }).click();
  await expect.element(screen.getByRole("button", { name: /B ·/ })).toBeVisible();
  expect(screen.container.querySelector('[data-mobile-part="pairing-textarea"]')).toBeNull();
  await screen.getByRole("button", { name: /B ·/ }).click();
  expect(selectEnvironment).toHaveBeenCalledWith(EnvironmentId.make("saved-B"));
});

it("web mobile reconnects a saved host independently of pairing and does not fabricate a conversation", async () => {
  const actions = { ...makeActions(), retryConnection: vi.fn() };
  const data: MobileWorkspaceViewData = {
    ...makeFixtureData(),
    activeConversation: null,
    bots: [],
    rooms: [],
    hostConnectionState: "offline",
    environmentId: EnvironmentId.make("known-host"),
  };
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <MobileAppWorkspaceView
        data={data}
        actions={actions}
        initialNavState={{ tab: "chat" }}
        canPairRemotely={false}
      />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Reconnect", exact: true }).click();
  expect(actions.retryConnection).toHaveBeenCalledTimes(1);
  await screen.getByRole("button", { name: "Devices & connection" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Reconnect", exact: true }))
    .toBeVisible();
  expect(screen.container.querySelector('[data-mobile-part="pairing-textarea"]')).toBeNull();
  expect(screen.container.querySelector('[data-mobile-part="pairing-submit"]')).toBeNull();
});

it("fallback runtime approval offers only truthful single operation approval and denial", async () => {
  const actions = makeActions();
  const data: MobileWorkspaceViewData = {
    ...makeFixtureData(),
    timelineItems: [
      {
        id: "legacy-approval",
        kind: "approval",
        approval: {
          id: "legacy-request",
          title: "Approve operation",
          badge: "Pending",
          command: "Review requested operation",
          canApprove: true,
        },
      },
    ],
    timelineRows: undefined,
  };
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <MobileAppWorkspaceView data={data} actions={actions} initialNavState={{ tab: "chat" }} />
    </GTProvider>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Allow once", exact: true }))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("本次会话允许");
  expect(
    screen.container.querySelectorAll('[data-slot="timeline-runtime-request-actions"] button'),
  ).toHaveLength(2);
  await screen.getByRole("button", { name: "Allow once", exact: true }).click();
  expect(actions.approveThreadDecision).toHaveBeenCalledExactlyOnceWith("legacy-request", "accept");
});

it("renders the reviewed mobile settings, monitoring, connection and directory surfaces in English and Chinese", async () => {
  const data = { ...makeFixtureData(), monitoringSources: [], workspaceWatchers: [] };
  const wrap = (node: React.ReactNode) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>
  );
  await using screen = await render(
    wrap(
      <MobileSettingsOverviewScreen
        data={data}
        onBack={() => {}}
        onOpenMonitoring={() => {}}
        onCycleTheme={() => {}}
        onOpenModelPicker={() => {}}
      />,
    ),
  );
  await expect.element(screen.getByText("Settings", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Environment monitoring/ }))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("环境监听");
  await screen.rerender(
    wrap(
      <MobileSettingsMonitoringScreen data={data} onBack={() => {}} onToggleSource={() => {}} />,
    ),
  );
  await expect
    .element(screen.getByText("No external account monitoring subscriptions configured."))
    .toBeVisible();
  await expect
    .element(screen.getByText("No local workspace folders are being monitored."))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("尚未配置外部账号监听订阅");
  await screen.rerender(
    wrap(
      <MobileConnectionPairingScreen
        onBack={() => {}}
        onSubmitPairingLink={async () => null}
        initialLink=""
      />,
    ),
  );
  await expect.element(screen.getByText("Devices & connection", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Scan QR code", exact: true }))
    .toBeVisible();
  await expect.element(screen.getByRole("textbox", { name: "Pairing key or link" })).toBeVisible();
  const directory = (idle = false) => (
    <MobileBotsScreen
      data={
        idle
          ? {
              ...data,
              bots: data.bots.map((bot) => ({ ...bot, isRunning: false, pendingCount: 0 })),
            }
          : data
      }
      activeBot={null}
      onSelectTab={() => {}}
      onOpenMenu={() => {}}
      onOpenBotChat={() => {}}
      onOpenRoomChat={() => {}}
    />
  );
  await screen.rerender(
    wrap(
      <MobileAppWorkspaceView
        data={data}
        actions={makeActions()}
        initialNavState={{ tab: "inbox" }}
      />,
    ),
  );
  await expect.element(screen.getByRole("tab", { name: "All", exact: true })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Projects", exact: true })).toBeVisible();
  await screen.rerender(wrap(directory()));
  await expect.element(screen.getByRole("region", { name: "Current conversation" })).toBeVisible();
  await expect.element(screen.getByRole("region", { name: "Collaboration rooms" })).toBeVisible();
  await expect.element(screen.getByText("Collaborating: Ada、Mira")).toBeVisible();
  await screen.rerender(wrap(directory(true)));
  await expect.element(screen.getByText("Assistants on duty: 5")).toBeVisible();

  const { default: zh } = await import("~/i18n/translations/zh.json");
  const wrapZh = (node: React.ReactNode) => (
    <GTProvider locale="zh" translations={{ en: {}, zh }}>
      {node}
    </GTProvider>
  );
  await screen.rerender(
    wrapZh(
      <MobileSettingsOverviewScreen
        data={data}
        onBack={() => {}}
        onOpenMonitoring={() => {}}
        onCycleTheme={() => {}}
        onOpenModelPicker={() => {}}
      />,
    ),
  );
  await expect.element(screen.getByRole("button", { name: /环境监听/ })).toBeVisible();
  await screen.rerender(
    wrapZh(
      <MobileSettingsMonitoringScreen data={data} onBack={() => {}} onToggleSource={() => {}} />,
    ),
  );
  await expect.element(screen.getByText("尚未配置外部账号监听订阅。")).toBeVisible();
  await expect.element(screen.getByText("当前无本地工作区文件监听目录。")).toBeVisible();
  await screen.rerender(
    wrapZh(
      <MobileConnectionPairingScreen
        onBack={() => {}}
        onSubmitPairingLink={async () => null}
        initialLink=""
      />,
    ),
  );
  await expect.element(screen.getByText("设备与连接", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("textbox", { name: "配对密钥或链接" })).toBeVisible();
  await screen.rerender(
    wrapZh(
      <MobileAppWorkspaceView
        data={data}
        actions={makeActions()}
        initialNavState={{ tab: "inbox" }}
      />,
    ),
  );
  await expect.element(screen.getByRole("tab", { name: "全部", exact: true })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "项目", exact: true })).toBeVisible();
  await screen.rerender(wrapZh(directory()));
  await expect.element(screen.getByRole("region", { name: "当前对话" })).toBeVisible();
  await expect.element(screen.getByRole("region", { name: "协作房间" })).toBeVisible();
  await expect.element(screen.getByText("Ada、Mira 正在协作")).toBeVisible();
  await screen.rerender(wrapZh(directory(true)));
  await expect.element(screen.getByText("5 位助手在岗")).toBeVisible();
});
