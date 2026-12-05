import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies.js';
import { codeSchema, nameArSchema, nameEnSchema } from './common.js';

export const LOCATION_TYPES = ['branch', 'warehouse'] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

const locationFields = {
  code: codeSchema,
  nameEn: nameEnSchema,
  nameAr: nameArSchema,
  city: z.string().trim().max(80).optional(),
  address: z.string().trim().max(240).optional(),
  phone: z.string().trim().max(32).optional(),
  /** IANA zone used for the branch's business day (dashboard "today", daily reports). */
  timezone: z.string().trim().max(64).refine(isTimeZone, 'Unknown time zone').optional(),
};

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * A branch sells and holds its own stock and has a currency; a standalone
 * warehouse only holds stock (SRS FR-INV-01). Both are stock locations.
 */
export const createLocationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('branch'), currency: z.enum(CURRENCY_CODES), ...locationFields }),
  z.object({ type: z.literal('warehouse'), ...locationFields }),
]);
export type CreateLocationInput = z.infer<typeof createLocationSchema>;

export const updateLocationSchema = z
  .object({ ...locationFields, isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateLocationInput = z.infer<typeof updateLocationSchema>;

export interface LocationDto {
  id: string;
  type: LocationType;
  code: string;
  nameEn: string;
  nameAr: string;
  currency: string | null;
  city: string | null;
  address: string | null;
  phone: string | null;
  timezone: string;
  isActive: boolean;
  createdAt: string;
}
