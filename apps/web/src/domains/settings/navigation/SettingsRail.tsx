import { T, useGT, useMessages } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";
import { observeResize } from "~/ui/dom/observeResize";
import { ArrowBendUpLeft, CaretRight, MagnifyingGlass, TreeStructure, X } from "~/ui/icons";
import { Input } from "~/ui/primitives/input";
import { Button } from "~/ui/primitives/button";
import { ProfileAvatar } from "../PersonalCenterSection";
import type { SettingsSurfaceProps } from "../settingsSurfaceProps";
import { SETTINGS_SECTIONS, type SettingsNavSectionId, type SettingsRowId } from "../settingsTypes";
import { SETTINGS_NAVIGATION, settingsPageFor } from "./settingsNavigation";
import { SETTINGS_SECTION_ICONS } from "./settingsSectionIcons";
import {
  computeHorizontalOverflowState,
  isSameOverflowState,
  NO_HORIZONTAL_OVERFLOW,
} from "~/ui/navigation/tabOverflow";

// The optional library belongs to this surface only. Unconnected hosts expose no route for it.
export type Pane = SettingsNavSectionId | "extensions";
const SECTION_ICONS = { ...SETTINGS_SECTION_ICONS, extensions: TreeStructure };

function revealSettingsNavItem(nav: HTMLElement, item: HTMLElement) {
  const [horiz, vert] = [nav.scrollWidth > nav.clientWidth, nav.scrollHeight > nav.clientHeight];
  if (!horiz && !vert) return;
  const [vp, bounds] = [nav.getBoundingClientRect(), item.getBoundingClientRect()];
  if (vert) {
    const top = vp.top + nav.clientTop;
    const bottom = top + nav.clientHeight;
    if (bounds.top < top) nav.scrollTop += bounds.top - top;
    else if (bounds.bottom > bottom) nav.scrollTop += bounds.bottom - bottom;
  }
  if (!horiz) return;
  const fade =
    Number.parseFloat(getComputedStyle(nav).getPropertyValue("--settings-nav-edge")) || 0;
  const gutter = Math.min(fade, Math.max(0, (vp.width - bounds.width) / 2));
  const [left, right] = [vp.left + gutter, vp.right - gutter];
  if (bounds.left < left) nav.scrollLeft += bounds.left - left;
  else if (bounds.right > right) nav.scrollLeft += bounds.right - right;
}

export type NavigationProps = {
  readonly profile: SettingsSurfaceProps["profile"];
  readonly libraryTitle: string | undefined;
  readonly currentSection: Pane;
  readonly onSelect: (section: Pane, row?: SettingsRowId) => void;
  readonly onClose?: (() => void) | undefined;
};

function useSettingsSearch(currentSection: Pane, libraryTitle: string | undefined) {
  const translate = useMessages();
  const navRef = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const searching = terms.length > 0;
  const currentPage =
    currentSection === "extensions" ? currentSection : settingsPageFor(currentSection).id;
  const results: {
    section: Pane;
    row?: SettingsRowId;
    title: string;
    context?: string;
  }[] = [];
  if (searching) {
    const matches = (values: readonly string[]) => {
      const text = values.join(" ").toLowerCase();
      return terms.every((term) => text.includes(term));
    };
    for (const item of SETTINGS_SECTIONS) {
      const title = translate(item.title);
      const start = results.length;
      if ("rows" in item) {
        for (const row of item.rows) {
          const label = translate(row.title);
          if (matches([label, ...row.keywords])) {
            results.push({
              section: item.id,
              row: row.id,
              title: label,
              context: label === title ? "" : title,
            });
          }
        }
      }
      if (
        results.length === start &&
        matches([
          title,
          translate(item.subtitle),
          ...("pageTitle" in item ? [translate(item.pageTitle)] : []),
          ...item.keywords,
        ])
      ) {
        results.push({ section: item.id, title });
      }
    }
    if (libraryTitle && matches([libraryTitle, "skills", "SKILL.md", "技能", "邻伴", "安装技能"])) {
      results.push({ section: "extensions", title: libraryTitle });
    }
  }
  const [overflow, setOverflow] = useState(NO_HORIZONTAL_OVERFLOW);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Keep edge cues synchronized with native scrolling and measured rail geometry.
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => {
      const next = computeHorizontalOverflowState(nav);
      setOverflow((cur) => (isSameOverflowState(cur, next) ? cur : next));
    };
    const resize = () => {
      const f = document.activeElement;
      const shown =
        f instanceof HTMLElement && f.matches('[data-slot="settings-nav-item"]') && nav.contains(f)
          ? f
          : nav.querySelector<HTMLElement>('[aria-current="page"]');
      if (shown) revealSettingsNavItem(nav, shown);
      measure();
    };
    measure();
    nav.addEventListener("scroll", measure, { passive: true });
    if (searching) nav.scrollTo({ left: 0, top: 0 });
    const stop = observeResize([nav, ...nav.children], resize);
    return () => (nav.removeEventListener("scroll", measure), stop());
  }, [searching]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- An external section change reveals the selected item, without moving focus.
  useLayoutEffect(() => {
    const nav = navRef.current;
    const selected = nav?.querySelector<HTMLElement>(
      `[data-section="${searching ? currentSection : currentPage}"]`,
    );
    if (nav && selected) revealSettingsNavItem(nav, selected);
  }, [currentSection, currentPage, searching]);

  return { navRef, query, setQuery, results, searching, currentPage, overflow };
}

export function SettingsNavigation(props: NavigationProps) {
  const { currentSection, libraryTitle, onSelect, onClose } = props;
  const gt = useGT();
  const searchInput = useRef<HTMLInputElement>(null);
  const search = useSettingsSearch(currentSection, libraryTitle);
  const { navRef, query, setQuery, results, searching, overflow } = search;
  return (
    <aside
      className="box-border flex w-62 flex-none flex-col border-0 bg-(--ex-rail) px-2.5 pt-4.5 pb-4"
      data-slot="settings-nav-pane"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || !searching) return;
        const input = searchInput.current;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setQuery("");
          input?.focus();
        } else if (event.target === input && event.key === "Enter" && results[0]) {
          event.preventDefault();
          onSelect(results[0].section, results[0].row);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const buttons = Array.from(navRef.current?.querySelectorAll("button") ?? []);
          const index = buttons.findIndex((item) => item === event.target);
          event.preventDefault();
          const next =
            event.key === "ArrowDown" ? index + 1 : index === -1 ? buttons.length - 1 : index - 1;
          (buttons[next] ?? input)?.focus();
        }
      }}
    >
      <div
        className="flex items-center justify-between gap-2 px-2.5 pb-3.5"
        data-slot="settings-nav-header"
      >
        <h2
          className="m-0 text-(length:--ex-text-title) leading-(--ex-leading-title) font-medium tracking-(--ex-tracking-title) text-(--ex-text)"
          data-slot="settings-nav-title"
        >
          <T>Settings</T>
        </h2>
        <div data-slot="settings-find">
          <MagnifyingGlass aria-hidden="true" size={14} />
          <Input
            ref={searchInput}
            type="search"
            unstyled
            size="sm"
            aria-label={gt("Search settings")}
            placeholder={gt("Search settings")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Clear search")}
              onClick={() => {
                setQuery("");
                searchInput.current?.focus();
              }}
            >
              <X size={13} aria-hidden="true" />
            </Button>
          )}
        </div>
        {onClose ? (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={gt("Back to workspace")}
            onClick={onClose}
          >
            <ArrowBendUpLeft size={13} weight="regular" aria-hidden="true" />
            <T>Back</T>
          </Button>
        ) : null}
      </div>
      <nav
        ref={navRef}
        aria-label={gt("Settings sections")}
        className="flex min-h-0 min-w-0 flex-col gap-4.5 overflow-y-auto"
        data-slot="settings-nav-list"
        data-overflow-start={overflow.canScrollStart ? "" : undefined}
        data-overflow-end={overflow.canScrollEnd ? "" : undefined}
        onFocus={(e) =>
          e.target.matches('[data-slot="settings-nav-item"]:focus-visible') &&
          revealSettingsNavItem(e.currentTarget, e.target)
        }
      >
        <NavigationItems {...props} search={search} />
      </nav>
    </aside>
  );
}

function NavigationItems(
  props: NavigationProps & { search: ReturnType<typeof useSettingsSearch> },
) {
  const { profile, currentSection, onSelect, libraryTitle, search } = props;
  const { searching, currentPage, results } = search;
  const gt = useGT();
  const translate = useMessages();
  return (
    <>
      {!searching && (
        <button
          type="button"
          data-slot="settings-nav-item"
          data-section="profile"
          className="flex min-h-8 min-w-0 flex-none items-center gap-2.25 rounded-(--ex-radius-row) px-2.5 text-start text-(length:--ex-text-ui) text-(--ex-text)"
          aria-label={gt("My profile")}
          aria-current={currentPage === "profile" ? "page" : undefined}
          data-active={currentPage === "profile" ? "" : undefined}
          onClick={() => onSelect("profile")}
        >
          <ProfileAvatar profile={profile} />
          <span className="truncate">{profile.displayName || gt("My profile")}</span>
          <CaretRight className="ms-auto shrink-0" size={13} aria-hidden="true" />
        </button>
      )}
      {searching ? (
        <div data-slot="settings-find-results">
          {!results.length ? <p role="status">{gt("No matching settings")}</p> : null}
          {results.map(({ section, row, title, context }) => {
            const Icon = SECTION_ICONS[section];
            return (
              <button
                type="button"
                key={row ?? section}
                data-slot="settings-nav-item"
                data-section={section}
                data-active={section === currentSection && !row ? "" : undefined}
                aria-current={section === currentSection && !row ? "page" : undefined}
                onClick={() => onSelect(section, row)}
              >
                <Icon size={15} aria-hidden="true" />
                <span>
                  {title}
                  {context && <small>{context}</small>}
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        SETTINGS_NAVIGATION.map((group) => (
          <div
            key={group.id}
            role="group"
            aria-label={translate(group.title)}
            className="flex min-w-0 flex-col gap-0.5"
            data-slot="settings-nav-group"
            data-group={group.id}
          >
            <h3
              className="m-0 px-2.5 pt-px pb-1 text-(length:--ex-text-caption) leading-(--ex-leading-caption) font-medium text-(--ex-text-muted)"
              data-slot="settings-nav-group-title"
              aria-hidden="true"
            >
              {translate(group.title)}
            </h3>
            <div className="flex min-w-0 flex-col gap-0.5" data-slot="settings-nav-group-items">
              {(libraryTitle && group.id === "workspace"
                ? [...group.sections, { id: "extensions" as const, title: libraryTitle }]
                : group.sections
              ).map((item) => {
                const sectionId = item.id;
                const active = sectionId === currentPage;
                const Icon = SECTION_ICONS[sectionId];
                return (
                  <button
                    key={sectionId}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    className="flex min-h-8 w-full items-center gap-2.25 rounded-(--ex-radius-row) px-2.5 text-start text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-normal text-(--ex-text-muted) transition-[background-color,color,transform]"
                    data-slot="settings-nav-item"
                    data-section={sectionId}
                    data-active={active ? "" : undefined}
                    onClick={() => onSelect(sectionId)}
                  >
                    <span
                      className="inline-flex flex-none items-center justify-center text-current"
                      data-slot="settings-nav-icon"
                    >
                      <Icon size={15} weight="regular" aria-hidden="true" />
                    </span>
                    <span className="truncate" data-slot="settings-nav-label">
                      {item.id === "extensions"
                        ? item.title
                        : translate("pageTitle" in item ? item.pageTitle : item.title)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))
      )}
    </>
  );
}
