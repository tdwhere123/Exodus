import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it } from "vite-plus/test";

import { TimelineRunNotice } from "~/domains/conversation/timeline/live/TimelineRunNotice";
import zh from "~/i18n/translations/zh.json";
import { timelineItem, turnItemBase } from "./timeline.test-fixtures";

beforeAll(async () => {
  await initializeGT({
    defaultLocale: "en",
    locales: ["en", "zh"],
    loadTranslations: async (locale) => (locale === "zh" ? zh : {}),
  });
});

function render(item: TimelineWindowItem["item"], locale = "zh") {
  const row = { ...timelineItem("notice", 1), messageId: null, item, textPreview: "Raw preview" };
  return renderToStaticMarkup(
    <GTProvider locale={locale} translations={{ zh, en: {} }}>
      <TimelineRunNotice row={row} />
    </GTProvider>,
  );
}

it("keeps requested, unconfirmed and confirmed stops distinct even with an identical reason", () => {
  const base = turnItemBase("notice", 1);
  const request = { ...base, type: "run_interrupt_request" as const, message: "Stopped by user" };
  expect(render(request)).toContain("<summary>已请求停止</summary>");
  expect(render({ ...request, unresponsiveAt: base.startedAt })).toContain(
    "<summary>尚未确认停止</summary>",
  );
  const receipt = {
    ...request,
    type: "run_interrupt_result" as const,
    status: "interrupted" as const,
  };
  const html = render(receipt);
  expect(html).toContain("<summary>已由你停止</summary>");
  expect(html).toContain("Stopped by user");
  expect(render(receipt, "en")).toContain(">Stopped by user</p>");
  expect(render({ ...receipt, message: "Stopped by the provider" })).toContain(
    "<summary>模型服务已停止本轮回复</summary>",
  );
  expect(render({ ...receipt, message: "Run interrupted before provider start" })).toContain(
    "<summary>已在模型启动前停止</summary>",
  );
  const other = render({ ...receipt, message: "Parent cancelled the task" });
  expect(other).toContain("<summary>已停止</summary>");
  expect(other).toContain("Parent cancelled the task");
});

it.each([
  ["provider_error", "模型服务出错"],
  ["transport_error", "连接出错"],
  ["permission_error", "权限被拒绝"],
  ["usage_limit", "已达到用量上限"],
  ["validation_error", "请求校验失败"],
  ["unknown", "执行出错"],
] as const)("summarizes %s without dropping the original failure", (kind, label) => {
  const html = render({
    ...turnItemBase("notice", 1),
    type: "error",
    failure: { class: kind, code: null, message: "Model rejected <request>", retryable: null },
  });
  expect(html).toContain(`<summary>${label}</summary>`);
  expect(html).toContain("Model rejected &lt;request&gt;");
});

it("localizes only errors and leaves ordinary system text alone", () => {
  const notice = {
    ...turnItemBase("notice", 1),
    type: "system_notice" as const,
    message: "Original",
  };
  expect(render({ ...notice, level: "error" })).toContain("<summary>系统出错</summary>");
  expect(render({ ...notice, level: "info" })).toContain(">Raw preview</p>");
});

it("shows the full conclusion and branch title only for a marked citation", () => {
  const notice = {
    ...turnItemBase("notice", 1),
    type: "system_notice" as const,
    title: "雨天方案",
    message: "二楼见。\n集合时间不变。",
  };
  expect(render(notice)).not.toContain("雨天方案");
  const html = render({ ...notice, forkConclusion: true });
  expect(html).toContain(notice.message);
  expect(html).toContain("来自分支 · 雨天方案");
});
