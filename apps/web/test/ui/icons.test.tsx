import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import * as ExodusIcons from "~/ui/icons";
import {
  ChatCircle,
  EXODUS_ICON_SIZES,
  EXODUS_ICON_WEIGHTS,
  ExodusIconProvider,
  House,
  MagnifyingGlass,
  PushPin,
  SidebarSimple,
} from "~/ui/icons";

const NON_ICON_EXPORTS = new Set([
  "EXODUS_ICON_SIZES",
  "EXODUS_ICON_WEIGHTS",
  "ExodusIconProvider",
]);

/** The curated semantic vocabulary for the shell; additions must be deliberate. */
const CURATED_ICON_NAMES = [
  "AppleLogo",
  "Archive",
  "ArrowBendUpLeft",
  "ArrowClockwise",
  "ArrowCounterClockwise",
  "ArrowDown",
  "ArrowSquareOut",
  "ArrowUDownLeft",
  "ArrowUp",
  "ArrowsInSimple",
  "ArrowsOutSimple",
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
  "ChartLine",
  "ChatCircle",
  "ChatCircleDots",
  "Check",
  "CheckCircle",
  "CircleHalf",
  "CircleNotch",
  "CirclesThree",
  "Clock",
  "Cloud",
  "Code",
  "Columns",
  "ComposerSend",
  "ComposerStop",
  "Copy",
  "CornersIn",
  "CornersOut",
  "Cpu",
  "Crown",
  "CursorClick",
  "Database",
  "DeviceMobile",
  "DictationWave",
  "DotsSixVertical",
  "DotsThree",
  "DownloadSimple",
  "DropboxLogo",
  "Envelope",
  "Eye",
  "EyeSlash",
  "FigmaLogo",
  "File",
  "FileText",
  "FileXls",
  "Files",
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
  "GithubLogo",
  "GitlabLogo",
  "Globe",
  "GoogleLogo",
  "Hammer",
  "HardDrives",
  "House",
  "IdentificationCard",
  "Image",
  "Info",
  "Key",
  "Keyboard",
  "Laptop",
  "Layout",
  "Lightbulb",
  "Lightning",
  "Link",
  "LinuxLogo",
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
  "NotionLogo",
  "Palette",
  "PaperPlaneTilt",
  "Paperclip",
  "Pause",
  "PencilSimple",
  "Play",
  "Plus",
  "PlusCircle",
  "Presentation",
  "PushPin",
  "PuzzlePiece",
  "Queue",
  "Robot",
  "RssSimple",
  "ShieldCheck",
  "SidebarSimple",
  "SignOut",
  "SlackLogo",
  "Sliders",
  "SlidersHorizontal",
  "SplitHorizontal",
  "Square",
  "SquareSplitHorizontal",
  "Stack",
  "Star",
  "Stop",
  "StripeLogo",
  "Table",
  "Tag",
  "TerminalWindow",
  "Trash",
  "Tray",
  "TreeStructure",
  "TrendDown",
  "TrendUp",
  "Triangle",
  "UploadSimple",
  "User",
  "UserCircle",
  "UsersThree",
  "Vault",
  "Warning",
  "WarningCircle",
  "WarningOctagon",
  "WindowsLogo",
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

  it("exports exactly the curated semantic vocabulary", () => {
    expect(iconEntries.map(([name]) => name).toSorted()).toEqual(
      [...CURATED_ICON_NAMES].toSorted(),
    );
  });

  it("keeps accessible SVG props, size, and sidebar direction through the Solar adapter", () => {
    const html = renderToStaticMarkup(
      <ExodusIconProvider size={18} mirrored>
        <SidebarSimple
          size={17}
          color="#456"
          className="my-icon"
          role="img"
          aria-label="Open tools"
          alt="Tools"
        />
      </ExodusIconProvider>,
    );
    expect(html).toContain('data-solar-icon="panel-left-linear"');
    expect(html).toContain('width="17"');
    expect(html).toContain('height="17"');
    expect(html).toContain('color="#456"');
    expect(html).toContain('class="my-icon"');
    expect(html).toContain('aria-label="Open tools"');
    expect(html).toContain("<title>Tools</title>");
    expect(html).toContain('transform="scale(-1, 1)"');
  });

  it("uses Bold Duotone only for an eligible distinction, not all bold controls", () => {
    expect(renderToStaticMarkup(<PushPin weight="regular" />)).toContain(
      'data-solar-icon="pin-linear"',
    );
    expect(renderToStaticMarkup(<PushPin weight="fill" />)).toContain(
      'data-solar-icon="pin-bold-duotone"',
    );
    expect(renderToStaticMarkup(<MagnifyingGlass weight="bold" aria-hidden />)).toContain(
      'data-solar-icon="magnifier-linear"',
    );
    expect(renderToStaticMarkup(<ExodusIcons.GoogleLogo />)).not.toContain("data-solar-icon");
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
