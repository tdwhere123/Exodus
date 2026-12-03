import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import * as ExodusIcons from "~/ui/icons";
import {
  ChatCircle,
  EXODUS_ICON_SIZES,
  EXODUS_ICON_WEIGHTS,
  ExodusIconProvider,
  House,
} from "~/ui/icons";

const NON_ICON_EXPORTS = new Set([
  "EXODUS_ICON_SIZES",
  "EXODUS_ICON_WEIGHTS",
  "ExodusIconProvider",
]);

/** The curated Phosphor vocabulary for the shell; additions must be deliberate. */
const CURATED_ICON_NAMES = [
  "Archive",
  "ArrowBendUpLeft",
  "ArrowClockwise",
  "ArrowCounterClockwise",
  "ArrowDown",
  "ArrowsInSimple",
  "ArrowsOutSimple",
  "ArrowSquareOut",
  "ArrowUDownLeft",
  "ArrowUp",
  "Bell",
  "BellSimple",
  "BookOpen",
  "Brain",
  "Bug",
  "CalendarBlank",
  "CaretDoubleLeft",
  "CaretDoubleRight",
  "CaretDown",
  "CaretLeft",
  "CaretRight",
  "CaretUp",
  "CaretUpDown",
  "ChatCircle",
  "ChatCircleDots",
  "Check",
  "CheckCircle",
  "CircleNotch",
  "Clock",
  "Cloud",
  "Code",
  "Columns",
  "Copy",
  "CornersIn",
  "CornersOut",
  "Cpu",
  "Crown",
  "Database",
  "DeviceMobile",
  "DotsSixVertical",
  "DotsThree",
  "DownloadSimple",
  "Envelope",
  "Eye",
  "EyeSlash",
  "File",
  "Files",
  "FileText",
  "FileXls",
  "FlowArrow",
  "Folder",
  "FolderOpen",
  "FolderSimple",
  "Gear",
  "GitBranch",
  "GitCommit",
  "GitDiff",
  "GitFork",
  "GitMerge",
  "GitPullRequest",
  "Globe",
  "GoogleLogo",
  "Hammer",
  "HardDrives",
  "House",
  "IdentificationCard",
  "Image",
  "Info",
  "Key",
  "Laptop",
  "Layout",
  "Lightbulb",
  "Lightning",
  "Link",
  "List",
  "ListBullets",
  "ListChecks",
  "Lock",
  "LockOpen",
  "MagnifyingGlass",
  "Microphone",
  "Minus",
  "MinusCircle",
  "Monitor",
  "Palette",
  "Paperclip",
  "PaperPlaneTilt",
  "Pause",
  "PencilSimple",
  "Play",
  "Plus",
  "PlusCircle",
  "Presentation",
  "PushPin",
  "Queue",
  "Robot",
  "ShieldCheck",
  "SidebarSimple",
  "SignOut",
  "Sliders",
  "SlidersHorizontal",
  "SplitHorizontal",
  "Square",
  "SquareSplitHorizontal",
  "Star",
  "Stop",
  "Table",
  "Tag",
  "TerminalWindow",
  "Trash",
  "Tray",
  "TreeStructure",
  "TrendDown",
  "TrendUp",
  "UploadSimple",
  "User",
  "UserCircle",
  "UsersThree",
  "Vault",
  "Warning",
  "WarningCircle",
  "WarningOctagon",
  "Wrench",
  "X",
  "XCircle",
] as const;

const iconEntries = Object.entries(ExodusIcons).filter(([name]) => !NON_ICON_EXPORTS.has(name));

describe("icons", () => {
  it("propagates default and explicit role weights and sizes through ExodusIconProvider", () => {
    expect(EXODUS_ICON_WEIGHTS).toEqual({
      nav: "regular",
      action: "regular",
      accent: "duotone",
      meta: "light",
      empty: "light",
      active: "fill",
    });
    expect(EXODUS_ICON_SIZES).toEqual({
      micro: 12,
      sm: 14,
      md: 16,
      lg: 20,
      empty: 32,
    });

    const defaultHtml = renderToStaticMarkup(
      <ExodusIconProvider>
        <House />
      </ExodusIconProvider>,
    );
    expect(defaultHtml).toContain("<svg");
    expect(defaultHtml).toContain('width="16"');
    expect(defaultHtml).toContain('height="16"');

    const emptyHtml = renderToStaticMarkup(
      <ExodusIconProvider weight={EXODUS_ICON_WEIGHTS.empty} size={EXODUS_ICON_SIZES.empty}>
        <ChatCircle />
      </ExodusIconProvider>,
    );
    expect(emptyHtml).toContain('width="32"');
    expect(emptyHtml).toContain('height="32"');
  });

  it("exports exactly the curated Phosphor vocabulary", () => {
    expect(iconEntries.map(([name]) => name).toSorted()).toEqual(
      [...CURATED_ICON_NAMES].toSorted(),
    );
  });

  it("renders every exported icon as one svg", () => {
    const html = renderToStaticMarkup(
      <ExodusIconProvider>
        {iconEntries.map(([name, IconComponent]) => {
          const Icon = IconComponent as ExodusIcons.Icon;
          return <Icon key={name} />;
        })}
      </ExodusIconProvider>,
    );
    expect(html.match(/<svg\b/gu) ?? []).toHaveLength(CURATED_ICON_NAMES.length);
  });
});
