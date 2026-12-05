/**
 * Feature flags a subscription plan can switch on. Plans themselves (limits,
 * prices, which features they include) live in the database and are edited by the
 * platform operator at runtime (SRS FR-SUB-01/02); only the vocabulary is code.
 */
export const PLAN_FEATURES = {
  seasons: { en: 'Seasons', ar: 'المواسم' },
  collections: { en: 'Collections', ar: 'الكولكشنز' },
  bulk_promotions: { en: 'Bulk promotions', ar: 'التخفيضات المجمعة' },
} as const;

export type PlanFeature = keyof typeof PLAN_FEATURES;

export const PLAN_FEATURE_CODES = Object.keys(PLAN_FEATURES) as [PlanFeature, ...PlanFeature[]];

/** Resources whose count is capped by the tenant's plan. `null` limit = unlimited. */
export type PlanLimitedResource = 'branches' | 'warehouses' | 'users';
