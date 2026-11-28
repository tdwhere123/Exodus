import type { ReactNode } from "react";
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
  Eye,
  File,
  Files,
  Folder,
  FolderOpen,
  Gear,
  GitBranch,
  Globe,
  House,
  IconContext,
  type Icon,
  type IconProps,
  type IconWeight,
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
} from "@phosphor-icons/react";

export type ExodusIconRole = "nav" | "action" | "meta" | "empty" | "active";

export const EXODUS_ICON_WEIGHTS: Readonly<Record<ExodusIconRole, IconWeight>> = {
  nav: "regular",
  action: "regular",
  meta: "light",
  empty: "thin",
  active: "fill",
};

export type ExodusIconSize = "micro" | "sm" | "md" | "lg" | "empty";

export const EXODUS_ICON_SIZES: Readonly<Record<ExodusIconSize, number>> = {
  micro: 12,
  sm: 14,
  md: 16,
  lg: 20,
  empty: 32,
};

export interface ExodusIconProviderProps {
  readonly children: ReactNode;
  readonly weight?: IconWeight;
  readonly size?: number;
  readonly mirrored?: boolean;
}

export function ExodusIconProvider({
  children,
  weight = EXODUS_ICON_WEIGHTS.nav,
  size = EXODUS_ICON_SIZES.md,
  mirrored = false,
}: ExodusIconProviderProps) {
  return <IconContext.Provider value={{ weight, size, mirrored }}>{children}</IconContext.Provider>;
}

export type { Icon, IconProps, IconWeight };

export {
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
};
