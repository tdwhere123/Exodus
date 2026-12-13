import { use, useRef, useState, type ReactNode } from "react";
import { CaretLeft, Cloud, Envelope, Tray, X } from "~/ui/icons";
import { ServiceMark } from "~/ui/brand/ServiceMark";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { pick, type SpecimenLocale } from "../../specimen/i18n/localizedCopy";
import { WorkContext } from "../streaming/WorkReplay";
import "./deskInbox.css";

interface Entry {
  id: string;
  time: string;
  source: string;
  title: string;
  detail: string;
  channel: "bot" | "gmail" | "mail" | "server";
  decision?: { accept: string; answer: (approved: boolean) => void };
}

// Only the project request is local. Export approval belongs to the same replay as the worker.
export function useDeskInbox(locale: SpecimenLocale) {
  const work = use(WorkContext);
  const [access, setAccess] = useState<boolean>();
  const today: Entry[] = [];
  if (work?.waiting) {
    today.push({
      id: "export",
      time: "10:42",
      source: pick({ zh: "Mira · 阅读笔记", en: "Mira · Reading notes" }, locale),
      channel: "bot",
      title: pick(
        { zh: "导出 18 条标注到阅读笔记？", en: "Export 18 highlights to your notes?" },
        locale,
      ),
      detail: pick(
        {
          zh: "Mira 的助手会按书名整理标注，写入「阅读笔记.md」。这次演示不会写入磁盘。",
          en: "Mira’s worker will group the highlights by book in Reading notes.md. This demo won’t write to disk.",
        },
        locale,
      ),
      decision: {
        accept: pick({ zh: "允许导出", en: "Export" }, locale),
        answer: (allowed) => work.decide(allowed ? "approved" : "denied"),
      },
    });
  }
  if (access === undefined) {
    today.push({
      id: "access",
      time: "09:18",
      source: pick({ zh: "Ren · 项目准入", en: "Ren · Access" }, locale),
      channel: "bot",
      title: pick({ zh: "允许 Ren 访问 Exodus 项目？", en: "Allow Ren to access Exodus?" }, locale),
      detail: pick(
        {
          zh: "Ren 需要查看项目里的同步逻辑。批准后，Ren 和它派出的助手可持续访问 Exodus，直到你在项目权限里撤销。这里只模拟你的选择。",
          en: "Ren needs to review the sync logic. Approval grants Ren and its workers access to Exodus until revoked in Project access. This is a simulation.",
        },
        locale,
      ),
      decision: { accept: pick({ zh: "允许访问", en: "Allow access" }, locale), answer: setAccess },
    });
  }
  today.push({
    id: "letter",
    time: "08:36",
    source: pick({ zh: "林夏", en: "Lin Xia" }, locale),
    channel: "gmail",
    title: pick(
      { zh: "周六的读书会改在湖边了", en: "Saturday’s book club is by the lake" },
      locale,
    ),
    detail: pick(
      {
        zh: "周六下午三点，我们在湖边书店二楼见。记得带上《瓦尔登湖》，这次每人挑一段喜欢的文字来读。",
        en: "See you upstairs at the lakeside bookshop at 3 pm on Saturday. Bring Walden and a passage you’d like to read aloud.",
      },
      locale,
    ),
  });
  const yesterday: Entry[] = [
    {
      id: "sync",
      time: "21:05",
      source: pick({ zh: "同步服务 · SSE", en: "Sync service · SSE" }, locale),
      channel: "server",
      title: pick({ zh: "平板上的批注已同步", en: "Tablet annotations synced" }, locale),
      detail: pick(
        {
          zh: "来自平板的 12 条批注已经同步到书库，原有批注都已保留。",
          en: "12 annotations from your tablet were added to the library. All previous annotations were kept.",
        },
        locale,
      ),
    },
    {
      id: "library",
      time: "16:22",
      source: pick({ zh: "市图书馆", en: "City Library" }, locale),
      channel: "mail",
      title: pick(
        { zh: "预约的《设计中的设计》到了", en: "Designing Design is ready for pickup" },
        locale,
      ),
      detail: pick(
        {
          zh: "《设计中的设计》已留在一楼借阅台，请在七天内携带读者证领取。",
          en: "Pick up Designing Design at the ground-floor desk within seven days. Bring your library card.",
        },
        locale,
      ),
    },
  ];
  const days = [
    { name: pick({ zh: "今天", en: "Today" }, locale), entries: today },
    { name: pick({ zh: "昨天", en: "Yesterday" }, locale), entries: yesterday },
  ].map((day) => ({ ...day, pending: day.entries.filter((item) => item.decision).length }));
  return { count: days.reduce((sum, day) => sum + day.pending, 0), access, days };
}

type Inbox = ReturnType<typeof useDeskInbox>;

function InboxEntry({ item, locale }: { item: Entry; locale: SpecimenLocale }) {
  const row = useRef<HTMLLIElement>(null);
  const { decision } = item;
  const actions = decision && (
    <div data-inbox-actions="">
      <button type="button" onClick={() => decision.answer(true)}>
        {decision.accept}
      </button>
      <button type="button" onClick={() => decision.answer(false)}>
        {pick({ zh: "拒绝", en: "Decline" }, locale)}
      </button>
    </div>
  );
  const service =
    item.channel === "gmail"
      ? "Gmail"
      : item.channel === "mail"
        ? pick({ zh: "邮件", en: "Mail" }, locale)
        : null;
  const source = (
    <span data-inbox-source={item.channel}>
      {item.channel === "gmail" && <ServiceMark service="gmail" size={14} />}
      {item.channel === "mail" && <Envelope size={13} aria-hidden />}
      {item.channel === "server" && <Cloud size={14} aria-hidden />}
      <span>
        {service && <span data-mail-service="">{service} · </span>}
        {item.source}
      </span>
      <time>{item.time}</time>
    </span>
  );
  return (
    <li ref={row}>
      <Popover>
        <PopoverTrigger
          data-inbox-message=""
          aria-label={[service, item.source, item.title].filter(Boolean).join(" · ")}
        >
          {source}
          <span>{item.title}</span>
        </PopoverTrigger>
        <PopoverPopup
          anchor={row}
          side="right"
          align="start"
          sideOffset={16}
          padding="none"
          aria-label={item.title}
        >
          <article data-desk-inbox-detail="">
            <header>
              {source}
              <PopoverClose aria-label={pick({ zh: "关闭详情", en: "Close details" }, locale)}>
                <X size={14} />
              </PopoverClose>
            </header>
            <h3>{item.title}</h3>
            <p>{item.detail}</p>
            {actions}
          </article>
        </PopoverPopup>
      </Popover>
      {actions}
    </li>
  );
}

export function DeskDirectory({
  inbox,
  locale,
  open,
  collapsed,
  onOpenChange,
  children,
}: {
  inbox: Inbox;
  locale: SpecimenLocale;
  open: boolean;
  collapsed: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const toggle = useRef<HTMLButtonElement>(null);
  const name = pick({ zh: "收件箱", en: "Inbox" }, locale);
  const label = inbox.count
    ? pick(
        { zh: name + "，" + inbox.count + " 项待处理", en: name + ", " + inbox.count + " pending" },
        locale,
      )
    : name;
  return (
    <div
      data-desk-directory=""
      data-desk-inbox={open || undefined}
      data-rail={collapsed || undefined}
      onKeyDown={(event) => {
        if (
          open &&
          event.key === "Escape" &&
          !event.defaultPrevented &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.preventDefault();
          onOpenChange(false);
          toggle.current?.focus();
        }
      }}
    >
      <header>
        <button
          ref={toggle}
          type="button"
          data-desk-inbox-trigger=""
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          aria-label={open ? pick({ zh: "返回邻伴", en: "Back to neighbors" }, locale) : label}
        >
          {open ? <CaretLeft size={14} /> : <Tray size={15} />}
          {!open && inbox.count > 0 && <sup aria-hidden="true">{inbox.count}</sup>}
        </button>
        {open && <h2>{name}</h2>}
      </header>
      <div data-desk-contacts="" hidden={open}>
        {children}
      </div>
      {open && (
        <section data-inbox-days="" aria-label={name}>
          {inbox.days.map(({ name: day, entries, pending }) => {
            const updates = entries.length - pending;
            return (
              <section key={day}>
                <h3>
                  {day}
                  <span>
                    {pending > 0 &&
                      pick({ zh: pending + " 项待处理 · ", en: pending + " pending · " }, locale)}
                    {pick(
                      {
                        zh: updates + " 条动态",
                        en: updates + (updates === 1 ? " update" : " updates"),
                      },
                      locale,
                    )}
                  </span>
                </h3>
                <ul>
                  {entries.map((item) => (
                    <InboxEntry key={item.id} item={item} locale={locale} />
                  ))}
                </ul>
              </section>
            );
          })}
        </section>
      )}
    </div>
  );
}
