export const LOCALES = ['ar', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

/** A label stored in both interface languages. */
export interface LocalizedName {
  nameEn: string;
  nameAr: string;
}
