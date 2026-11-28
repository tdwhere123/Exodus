export type SpecimenLocale = "zh" | "en";

/** Specimen fixture copy ships in both languages; it never reaches production catalogs. */
export interface Bilingual {
  readonly zh: string;
  readonly en: string;
}

export const pick = (copy: Bilingual, locale: SpecimenLocale) => copy[locale];
