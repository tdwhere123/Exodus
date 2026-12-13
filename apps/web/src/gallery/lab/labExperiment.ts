import type { ComponentType, ReactNode } from "react";

import type { ExodusThemeId } from "~/ui/theme";

import type { Bilingual, SpecimenLocale } from "../specimen/i18n/localizedCopy";
import type { LabClock } from "./labClock";
import type { useDeskTypography } from "./desk/useDeskTypography";
import type { DeskPalette } from "~/appearance/deskPalette";

export interface LabRenderContext {
  readonly clock: LabClock;
  readonly locale: SpecimenLocale;
  readonly theme: ExodusThemeId;
  readonly comparing: boolean;
  readonly isReference?: boolean;
  readonly windowControlsSlot?: ReactNode;
  readonly typography?: ReturnType<typeof useDeskTypography>;
  readonly deskPalette?: DeskPalette | undefined;
  readonly onThemeChange: (theme: ExodusThemeId) => void;
  readonly onLocaleChange: (locale: SpecimenLocale) => void;
}

interface LabVariant {
  readonly id: string;
  readonly baseTheme?: ExodusThemeId;
  readonly name: Bilingual;
  /** What this variant bets on, phrased so a run can confirm or refute it. */
  readonly hypothesis: Bilingual;
  readonly render: (context: LabRenderContext) => ReactNode;
}

/**
 * One design question answered by comparing variants on identical content, timing, and viewport.
 * Delete an experiment once its decision lands in production; keep it only while it still
 * answers an open question or guards a reusable comparison.
 */
export interface LabExperiment {
  readonly Scope?: ComponentType<{ readonly children: ReactNode }>;
  readonly id: string;
  readonly title: Bilingual;
  readonly question: Bilingual;
  /** Compare one candidate at a time with this reference when there are many variants. */
  readonly referenceId?: string;
  /** What to watch while the run plays; the evidence a reviewer should collect. */
  readonly observe: readonly Bilingual[];
  readonly durationMs: (locale: SpecimenLocale) => number;
  readonly variants: readonly LabVariant[];
}
