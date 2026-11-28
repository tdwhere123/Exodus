import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowSquareOut,
  ArrowUDownLeft,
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
  ChatCircleDots,
  Check,
  CheckCircle,
  CircleNotch,
  Clock,
  Code,
  Copy,
  DeviceMobile,
  DotsThree,
  Envelope,
  EXODUS_ICON_SIZES,
  EXODUS_ICON_WEIGHTS,
  ExodusIconProvider,
  Eye,
  EyeSlash,
  File,
  Files,
  FileText,
  FileXls,
  FlowArrow,
  Folder,
  FolderOpen,
  Gear,
  GitBranch,
  GitPullRequest,
  Globe,
  Hammer,
  House,
  Image,
  Info,
  Layout,
  Lightbulb,
  Lightning,
  Link,
  ListChecks,
  Lock,
  MagnifyingGlass,
  Minus,
  Paperclip,
  PaperPlaneTilt,
  PencilSimple,
  Play,
  Plus,
  Presentation,
  PushPin,
  Robot,
  ShieldCheck,
  SidebarSimple,
  SlidersHorizontal,
  SplitHorizontal,
  Star,
  Stop,
  TerminalWindow,
  Trash,
  UsersThree,
  Warning,
  WarningCircle,
  WarningOctagon,
  Wrench,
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
      ["ArrowSquareOut", ArrowSquareOut],
      ["ArrowUDownLeft", ArrowUDownLeft],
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
      ["ChatCircleDots", ChatCircleDots],
      ["Check", Check],
      ["CheckCircle", CheckCircle],
      ["CircleNotch", CircleNotch],
      ["Clock", Clock],
      ["Code", Code],
      ["Copy", Copy],
      ["DeviceMobile", DeviceMobile],
      ["DotsThree", DotsThree],
      ["Envelope", Envelope],
      ["Eye", Eye],
      ["EyeSlash", EyeSlash],
      ["File", File],
      ["Files", Files],
      ["FileText", FileText],
      ["FileXls", FileXls],
      ["FlowArrow", FlowArrow],
      ["Folder", Folder],
      ["FolderOpen", FolderOpen],
      ["Gear", Gear],
      ["GitBranch", GitBranch],
      ["GitPullRequest", GitPullRequest],
      ["Globe", Globe],
      ["Hammer", Hammer],
      ["House", House],
      ["Image", Image],
      ["Info", Info],
      ["Layout", Layout],
      ["Lightbulb", Lightbulb],
      ["Lightning", Lightning],
      ["Link", Link],
      ["ListChecks", ListChecks],
      ["Lock", Lock],
      ["MagnifyingGlass", MagnifyingGlass],
      ["Minus", Minus],
      ["Paperclip", Paperclip],
      ["PaperPlaneTilt", PaperPlaneTilt],
      ["PencilSimple", PencilSimple],
      ["Play", Play],
      ["Plus", Plus],
      ["Presentation", Presentation],
      ["PushPin", PushPin],
      ["Robot", Robot],
      ["ShieldCheck", ShieldCheck],
      ["SidebarSimple", SidebarSimple],
      ["SlidersHorizontal", SlidersHorizontal],
      ["SplitHorizontal", SplitHorizontal],
      ["Star", Star],
      ["Stop", Stop],
      ["TerminalWindow", TerminalWindow],
      ["Trash", Trash],
      ["UsersThree", UsersThree],
      ["Warning", Warning],
      ["WarningCircle", WarningCircle],
      ["WarningOctagon", WarningOctagon],
      ["Wrench", Wrench],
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
