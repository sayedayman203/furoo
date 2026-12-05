import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Locale } from '@mbr/shared';
import { ar, en, type MessageKey } from './messages';

const STORAGE_KEY = 'mbr.locale';

interface I18n {
  locale: Locale;
  dir: 'rtl' | 'ltr';
  setLocale: (l: Locale) => void;
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
  /** Picks the right half of a bilingual record. */
  name: (r: { nameEn: string; nameAr: string }) => string;
  number: (n: number | string) => string;
  money: (amount: number | string, currency: string) => string;
  dateTime: (iso: string) => string;
}

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(() => (localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'ar'));
  const dir = locale === 'ar' ? 'rtl' : 'ltr';

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = dir;
    localStorage.setItem(STORAGE_KEY, locale);
  }, [locale, dir]);

  const t = useCallback<I18n['t']>(
    (key, vars) => {
      const template = (locale === 'ar' ? ar : en)[key] ?? key;
      return vars ? template.replace(/\{(\w+)\}/g, (_, v: string) => String(vars[v] ?? `{${v}}`)) : template;
    },
    [locale],
  );

  const value = useMemo<I18n>(() => {
    // Latin digits in both languages: retail staff read SKUs and prices that way.
    const tag = locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
    const numberFmt = new Intl.NumberFormat(tag, { maximumFractionDigits: 3 });
    const dateFmt = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' });
    return {
      locale,
      dir,
      setLocale,
      t,
      name: (r) => (locale === 'ar' ? r.nameAr : r.nameEn),
      number: (n) => numberFmt.format(Number(n)),
      money: (amount, currency) =>
        new Intl.NumberFormat(tag, { style: 'currency', currency, currencyDisplay: 'code', maximumFractionDigits: 2 }).format(Number(amount)),
      dateTime: (iso) => dateFmt.format(new Date(iso)),
    };
  }, [locale, dir, t]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useI18n outside I18nProvider');
  return ctx;
}
