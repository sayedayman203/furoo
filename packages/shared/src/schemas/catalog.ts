import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies.js';
import { codeSchema, moneySchema, nameArSchema, nameEnSchema } from './common.js';

const localized = { nameEn: nameEnSchema, nameAr: nameArSchema };

export const createSizeSchema = z.object({ code: z.string().trim().min(1).max(12), sortOrder: z.number().int().min(0).max(999) });
export const createColourSchema = z.object({
  code: codeSchema,
  ...localized,
  hex: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
});
export const createCategorySchema = z.object({ ...localized, parentId: z.uuid().optional() });
/** Seasons and collections exist only on plans with the matching feature (FR-CAT-06). */
export const createSeasonSchema = z.object({ code: codeSchema, ...localized });
export const createCollectionSchema = z.object({ code: codeSchema, ...localized, seasonId: z.uuid().optional() });

const productFields = {
  code: codeSchema,
  ...localized,
  description: z.string().trim().max(2000).optional(),
  categoryId: z.uuid().nullable().optional(),
  seasonId: z.uuid().nullable().optional(),
  collectionId: z.uuid().nullable().optional(),
  /** FR-CAT-05: per-product till limits. */
  maxDiscountPct: z.number().min(0).max(100).default(0),
  isReturnable: z.boolean().default(true),
  isExchangeable: z.boolean().default(true),
};

export const createProductSchema = z.object(productFields);
export type CreateProductInput = z.infer<typeof createProductSchema>;

export const updateProductSchema = z
  .object({ ...productFields, isActive: z.boolean() })
  .omit({ code: true })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateProductInput = z.infer<typeof updateProductSchema>;

/** Builds the size x colour matrix; existing combinations are kept untouched. */
export const generateVariantsSchema = z.object({
  sizeIds: z.array(z.uuid()).min(1).max(30),
  colourIds: z.array(z.uuid()).min(1).max(30),
});
export type GenerateVariantsInput = z.infer<typeof generateVariantsSchema>;

export const updateVariantSchema = z
  .object({
    sku: z.string().trim().min(1).max(64),
    barcode: z
      .string()
      .trim()
      .regex(/^[0-9A-Za-z-]{4,32}$/),
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateVariantInput = z.infer<typeof updateVariantSchema>;

export const createPriceListSchema = z.object({
  currency: z.enum(CURRENCY_CODES),
  name: z.string().trim().min(1).max(80),
});

/** Upsert variant prices in one price list. `price: null` removes the price. */
export const setPricesSchema = z.object({
  items: z
    .array(z.object({ variantId: z.uuid(), price: moneySchema.nullable() }))
    .min(1)
    .max(1000),
});
export type SetPricesInput = z.infer<typeof setPricesSchema>;

export interface VariantDto {
  id: string;
  sku: string;
  barcode: string;
  size: { id: string; code: string };
  colour: { id: string; code: string; nameEn: string; nameAr: string; hex: string | null };
  isActive: boolean;
  /** Price per currency code, as decimal strings. */
  prices: Record<string, string>;
}

export interface ProductDto {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  description: string | null;
  category: { id: string; nameEn: string; nameAr: string } | null;
  seasonId: string | null;
  collectionId: string | null;
  maxDiscountPct: number;
  isReturnable: boolean;
  isExchangeable: boolean;
  isActive: boolean;
  variantCount: number;
  variants?: VariantDto[];
}
