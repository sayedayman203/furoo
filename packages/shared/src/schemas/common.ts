import { z } from 'zod';

export const uuidSchema = z.uuid();

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(100).optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** Codes are short, human-typed identifiers (branch code, product style code, ...). */
export const codeSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'Use letters, digits, "-" and "_" only');

export const nameEnSchema = z.string().trim().min(1).max(120);
export const nameArSchema = z.string().trim().min(1).max(120);

/** Money travels as a decimal string to avoid floating point drift ("349.50"). */
export const moneySchema = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,3})?$/, 'Invalid amount');
