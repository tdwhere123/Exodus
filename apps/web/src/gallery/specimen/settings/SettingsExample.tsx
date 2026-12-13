import { useState } from "react";
import {
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  IMAP_CONNECTOR_KIND,
  IMAP_READONLY_SCOPE,
  type ExternalAccountPublic,
} from "@exodus/contracts/observation";
import {
  SubscriptionSourceFields,
  emptySubscriptionSourceDraft,
} from "~/domains/work/automation/sources/ExternalAccountsPanel";
import type { SettingsSectionId } from "~/domains/settings/settingsTypes";
import { CaretRight } from "~/ui/icons";
import { pick, type SpecimenLocale, type Bilingual } from "../i18n/localizedCopy";

const examples: Partial<Record<SettingsSectionId, readonly [Bilingual, Bilingual]>> = {
  profile: [
    { zh: "关于我可以写什么？", en: "What belongs in About me?" },
    {
      zh: "“我在整理一份家庭口述史。提到年份时，请注明出处，不确定的地方单独列出。” 写在这里的内容所有邻伴都能读到。",
      en: "“I’m collecting family stories. Cite the source of each date and flag uncertain details.” All Bots can read this note.",
    },
  ],
  general: [
    { zh: "回复中途，我又发了一句话", en: "Sending a message during a reply" },
    {
      zh: "Mira 正在整理整本书。补发“只整理第三章”适合引导当前执行。想让她整理完再列书单，就选排队发送。",
      en: "While Mira is outlining a book, steer with “Only cover chapter three.” Queue “Make a reading list next” to wait until she finishes.",
    },
  ],
  models: [
    { zh: "哪些对话会使用默认模型？", en: "When does the default model apply?" },
    {
      zh: "给 Mira 单独选过模型后，更改这里的默认值会保留她的选择。没有单独指定模型的新对话使用默认值。",
      en: "If Mira already has a model, changing the default preserves her choice. New conversations without an override use this default.",
    },
  ],
  usage: [
    { zh: "示例数据 · 怎样读预算和用量？", en: "Sample data · Usage and budgets" },
    {
      zh: "用量、费用和剩余额度均为示例。预算留空表示不限，填 0 就是零额度。计费数据缺失时，费用不会按零计算。",
      en: "Usage, costs and limits are examples. Leave a limit blank for no cap. Zero is a real cap. Unknown charges are left unpriced.",
    },
  ],
  projects: [
    { zh: "只让 Mira 使用一个项目", en: "Giving only Mira access to a project" },
    {
      zh: "展开 Exodus，打开 Mira 的开关，其他邻伴保持关闭。切换空间不会把这份授权转给其他邻伴。",
      en: "Expand Exodus and enable only Mira. Switching spaces leaves the other Bots’ access unchanged.",
    },
  ],
  spaces: [
    { zh: "视图和权限有什么区别？", en: "Views and permissions" },
    {
      zh: "隐藏终端只会改变你的工作区。要收回邻伴对文件夹的访问，请前往「项目与工作树」。",
      en: "Hiding a terminal only affects your workspace. Revoke folder access in Projects & Worktrees.",
    },
  ],
  observation: [
    { zh: "示例 · 只关注出版社发来的新邮件", en: "Example · Follow new mail from a publisher" },
    {
      zh: "先单独连接 Gmail，再按标签和发件人创建订阅。想让 Mira 写摘要，还要单独授权并设置自动化。下方可以试填，不会连接邮箱。",
      en: "Connect Gmail and filter a subscription by label and sender. Grant access separately and set up an automation for Mira to summarize it. This example never connects to a mailbox.",
    },
  ],
  automations: [
    { zh: "每天整理一次，还是收到消息就处理？", en: "A schedule or a new event?" },
    {
      zh: "每晚整理当天的批注，用定时规则。希望在特定邮件到达时整理摘要，先到「环境监听」连接邮箱并建立订阅。",
      en: "Schedule an evening note review. For a summary when matching mail arrives, connect the account and create a subscription in Environment monitoring first.",
    },
  ],
  devices: [
    { zh: "连接另一台设备", en: "Connecting another device" },
    {
      zh: "在平板上使用同一台主机时，可以要求新设备先获得你的确认。移除已配对设备会撤销它的连接。",
      en: "Require confirmation before a new tablet connects to this host. Removing a paired device revokes its connection.",
    },
  ],
  diagnostics: [
    { zh: "排查问题时先看哪里？", en: "Where to start troubleshooting" },
    {
      zh: "记录问题发生的时间和应用版本，再查对应时段的日志。分享诊断信息前，先检查其中的本地路径。",
      en: "Note the time and app version, then check the logs for that interval. Review local paths before sharing diagnostics.",
    },
  ],
  backup: [
    { zh: "示例 · 换电脑后恢复阅读笔记", en: "Example · Restore notes on a new computer" },
    {
      zh: "在旧主机导出备份，在新主机验证归档并检查项目路径。例如把旧的 /home/lin/Notes 映射到 /Users/lin/Notes。核对后再离线恢复。",
      en: "Export on the old host. Verify the archive and review project paths on the new host. For instance, map /home/lin/Notes to /Users/lin/Notes before offline restore.",
    },
  ],
};

function MailExample({ locale }: { locale: SpecimenLocale }) {
  const [draft, setDraft] = useState<ReturnType<typeof emptySubscriptionSourceDraft>>(() => ({
    ...emptySubscriptionSourceDraft(),
    registryValues: { accountId: "sample-gmail", label: "INBOX", sender: "editor@example.com" },
  }));
  const stamp = "2026-01-01T00:00:00Z";
  const accounts: ExternalAccountPublic[] = [
    { connectorKind: GMAIL_CONNECTOR_KIND, accountId: "sample-gmail", scope: GMAIL_READONLY_SCOPE },
    { connectorKind: IMAP_CONNECTOR_KIND, accountId: "sample-imap", scope: IMAP_READONLY_SCOPE },
  ].map(({ connectorKind, accountId, scope }) => ({
    connectorKind,
    accountId,
    scopes: [scope],
    credentialScopeKey: accountId,
    subject: pick({ zh: "示例邮箱", en: "Sample inbox" }, locale),
    status: "active",
    createdAt: stamp,
    updatedAt: stamp,
    revokedAt: null,
  }));
  return (
    <div data-mail-example="">
      <SubscriptionSourceFields
        posture="mail"
        draft={draft}
        onDraftChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
        projects={[]}
        showWatchProject={false}
        catalogEntry={null}
        externalAccounts={accounts}
        accountStatus="ready"
        disabled={false}
      />
    </div>
  );
}

export function SettingsExample({
  section,
  locale,
}: {
  section: SettingsSectionId;
  locale: SpecimenLocale;
}) {
  const example = examples[section];
  if (!example) return null;
  const [title, copy] = example;
  return (
    <details data-settings-example="" open={section === "backup"}>
      <summary>
        <CaretRight size={12} aria-hidden="true" />
        {pick(title, locale)}
      </summary>
      <p>{pick(copy, locale)}</p>
      {section === "observation" && <MailExample locale={locale} />}
    </details>
  );
}
