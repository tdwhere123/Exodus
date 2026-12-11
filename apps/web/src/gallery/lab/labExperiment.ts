import type { ReactNode } from "react";

import type { ResolvedAppearance } from "~/ui/theme";

import type { Bilingual, SpecimenLocale } from "../specimen/i18n/localizedCopy";
import type { LabClock } from "./labClock";

export interface LabRenderContext {
  readonly clock: LabClock;
  readonly locale: SpecimenLocale;
  readonly appearance: ResolvedAppearance;
}

interface LabVariant {
  readonly id: string;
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
  readonly id: string;
  readonly title: Bilingual;
  readonly question: Bilingual;
  /** What to watch while the run plays; the evidence a reviewer should collect. */
  readonly observe: readonly Bilingual[];
  readonly durationMs: (locale: SpecimenLocale) => number;
  readonly variants: readonly LabVariant[];
}
