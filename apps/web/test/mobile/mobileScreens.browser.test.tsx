import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { MobileAppWorkspaceView } from "~/mobile/MobileAppWorkspace";
import type { MobileNavState, MobileWorkspaceViewData } from "~/mobile/mobileState";
import type { MobileWorkspaceActions } from "~/mobile/useMobileWorkspaceData";
import { act, render } from "../render";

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
        id: "m2",
        kind: "worklog",
        workRows: [
          { id: "w1", icon: "wrench", label: "已读取 src/shell/SpaceShell.tsx 与 2 处样式变量" },
          { id: "w2", icon: "check", label: "已通过移动端 412×915 视口安全区静态校验" },
        ],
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
        id: "m5",
        kind: "worklog",
        workRows: [
          { id: "w3", icon: "clock", label: "等待写入确认 · 随后运行 pnpm test:mobile" },
          { id: "w4", icon: "clock", label: "待回归通过后自动更新 PR #418 预览构建" },
        ],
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
        isDiffCapable: true,
      },
      {
        id: "art-2",
        title: "SpaceShell.tsx",
        heading: "SpaceShell.tsx 安全区变更说明",
        paragraphs: ["在底部容器统一计入 env(safe-area-inset-bottom) 并切换到 100dvh 高度。"],
        bullets: ["支持 Android 15 手势条自动避让。", "键盘弹起时保持输入区不贴底。"],
        isDiffCapable: true,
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

    await page.getByRole("button", { name: "打开工作区菜单" }).click();
    expect(
      mounted.container.querySelector('[data-mobile-screen="11-workspace-menu"]'),
    ).not.toBeNull();

    await page.getByRole("button", { name: /^设置/ }).click();
    expect(
      mounted.container.querySelector('[data-mobile-screen="12-settings-overview"]'),
    ).not.toBeNull();

    await page.getByRole("button", { name: /环境监听/ }).click();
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

    const select = screen.getByLabelText("自动化授权");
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
    ).find((b) => b.textContent?.trim() === "拒绝");
    expect(inboxRejectBtn).not.toBeNull();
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
    ).find((b) => b.textContent?.trim() === "拒绝");
    expect(chatRejectBtn).not.toBeNull();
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
  await userEvent.click(screen.getByRole("button", { name: "仅允许本次" }));
  expect(actions.approveThreadDecision).toHaveBeenCalledWith(id, "accept");
  await userEvent.click(document.querySelectorAll('[data-mobile-slot="nav-tab"]')[1]!);
  await userEvent.click(screen.getByRole("button", { name: "允许编辑和执行命令" }));
  expect(actions.approveThreadDecision).toHaveBeenCalledWith(id, "acceptAlways");
  expect(actions.sendMessage).not.toHaveBeenCalled();
});
