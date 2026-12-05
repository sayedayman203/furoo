import { CURRENCY_CODES, PLAN_FEATURE_CODES, passwordSchema } from '@mbr/shared';
import { z } from 'zod';

const limit = z.number().int().min(0).nullable();

/** FR-SUB-01/02: plans, their limits, features and price are data the operator edits. */
export const planSchema = z.object({
  code: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/),
  nameEn: z.string().trim().min(1).max(80),
  nameAr: z.string().trim().min(1).max(80),
  priceMonthly: z.string().regex(/^\d{1,8}(\.\d{1,2})?$/),
  priceCurrency: z.string().length(3).default('USD'),
  maxBranches: limit,
  maxWarehouses: limit,
  maxUsers: limit,
  features: z.array(z.enum(PLAN_FEATURE_CODES)).default([]),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});
export type PlanInput = z.infer<typeof planSchema>;

export const updatePlanSchema = planSchema.omit({ code: true }).partial();
export type UpdatePlanInput = z.infer<typeof updatePlanSchema>;

export const provisionTenantSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  name: z.string().trim().min(2).max(120),
  planCode: z.string(),
  /** Price lists to open up front, one per currency the company trades in. */
  currencies: z.array(z.enum(CURRENCY_CODES)).min(1).max(7).default(['EGP']),
  owner: z.object({
    email: z.email().trim().toLowerCase(),
    fullName: z.string().trim().min(2).max(120),
    password: passwordSchema,
    locale: z.enum(['ar', 'en']).default('ar'),
  }),
});
export type ProvisionTenantInput = z.infer<typeof provisionTenantSchema>;

export const updateTenantSchema = z
  .object({ planCode: z.string(), status: z.enum(['active', 'suspended']), name: z.string().trim().min(2).max(120) })
  .partial();
export type UpdateTenantInput = z.infer<typeof updateTenantSchema>;
