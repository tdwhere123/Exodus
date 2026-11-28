import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowsInSimple,
  ArrowsOutSimple,
  Bell,
  Bug,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  CaretUpDown,
  ChatCircle,
  Check,
  CheckCircle,
  CircleNotch,
  Clock,
  Copy,
  DotsThree,
  EXODUS_ICON_SIZES,
  EXODUS_ICON_WEIGHTS,
  ExodusIconProvider,
  Eye,
  File,
  Files,
  Folder,
  FolderOpen,
  Gear,
  GitBranch,
  Globe,
  House,
  Info,
  Layout,
  ListChecks,
  MagnifyingGlass,
  Minus,
  Paperclip,
  PaperPlaneTilt,
  PencilSimple,
  Plus,
  PushPin,
  Robot,
  SidebarSimple,
  SlidersHorizontal,
  SplitHorizontal,
  Stop,
  TerminalWindow,
  Trash,
  UsersThree,
  Warning,
  WarningCircle,
  X,
} from "./icons";

describe("icons", () => {
  it("propagates default and explicit role weights and sizes through ExodusIconProvider", () => {
    expect(EXODUS_ICON_WEIGHTS).toEqual({
      nav: "regular",
      action: "regular",
      meta: "light",
      empty: "thin",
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

  it("renders every curated Phosphor UI icon export cleanly", () => {
    const iconEntries = [
      ["ArrowClockwise", ArrowClockwise],
      ["ArrowCounterClockwise", ArrowCounterClockwise],
      ["ArrowsInSimple", ArrowsInSimple],
      ["ArrowsOutSimple", ArrowsOutSimple],
      ["Bell", Bell],
      ["Bug", Bug],
      ["CaretDown", CaretDown],
      ["CaretLeft", CaretLeft],
      ["CaretRight", CaretRight],
      ["CaretUp", CaretUp],
      ["CaretUpDown", CaretUpDown],
      ["ChatCircle", ChatCircle],
      ["Check", Check],
      ["CheckCircle", CheckCircle],
      ["CircleNotch", CircleNotch],
      ["Clock", Clock],
      ["Copy", Copy],
      ["DotsThree", DotsThree],
      ["Eye", Eye],
      ["File", File],
      ["Files", Files],
      ["Folder", Folder],
      ["FolderOpen", FolderOpen],
      ["Gear", Gear],
      ["GitBranch", GitBranch],
      ["Globe", Globe],
      ["House", House],
      ["Info", Info],
      ["Layout", Layout],
      ["ListChecks", ListChecks],
      ["MagnifyingGlass", MagnifyingGlass],
      ["Minus", Minus],
      ["Paperclip", Paperclip],
      ["PaperPlaneTilt", PaperPlaneTilt],
      ["PencilSimple", PencilSimple],
      ["Plus", Plus],
      ["PushPin", PushPin],
      ["Robot", Robot],
      ["SidebarSimple", SidebarSimple],
      ["SlidersHorizontal", SlidersHorizontal],
      ["SplitHorizontal", SplitHorizontal],
      ["Stop", Stop],
      ["TerminalWindow", TerminalWindow],
      ["Trash", Trash],
      ["UsersThree", UsersThree],
      ["Warning", Warning],
      ["WarningCircle", WarningCircle],
      ["X", X],
    ] as const;

    const html = renderToStaticMarkup(
      <ExodusIconProvider>
        {iconEntries.map(([name, IconComponent]) => (
          <IconComponent key={name} />
        ))}
      </ExodusIconProvider>,
    );

    const svgMatches = html.match(/<svg\b/gu) ?? [];
    expect(svgMatches).toHaveLength(iconEntries.length);
  });
});
