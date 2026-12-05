/**
 * Currencies supported for branches and price lists (Egypt + GCC markets).
 * Amounts are always stored per currency and never converted (SRS FR-CAT-04, FR-REP-05).
 */
export const CURRENCIES = {
  EGP: { code: 'EGP', minorUnits: 2, nameEn: 'Egyptian Pound', nameAr: 'جنيه مصري' },
  SAR: { code: 'SAR', minorUnits: 2, nameEn: 'Saudi Riyal', nameAr: 'ريال سعودي' },
  AED: { code: 'AED', minorUnits: 2, nameEn: 'UAE Dirham', nameAr: 'درهم إماراتي' },
  KWD: { code: 'KWD', minorUnits: 3, nameEn: 'Kuwaiti Dinar', nameAr: 'دينار كويتي' },
  QAR: { code: 'QAR', minorUnits: 2, nameEn: 'Qatari Riyal', nameAr: 'ريال قطري' },
  BHD: { code: 'BHD', minorUnits: 3, nameEn: 'Bahraini Dinar', nameAr: 'دينار بحريني' },
  OMR: { code: 'OMR', minorUnits: 3, nameEn: 'Omani Rial', nameAr: 'ريال عماني' },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;

export const CURRENCY_CODES = Object.keys(CURRENCIES) as [CurrencyCode, ...CurrencyCode[]];
