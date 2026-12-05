import { z } from 'zod';
import { roleAssignmentSchema } from './rbac.js';

export const passwordSchema = z.string().min(10, 'At least 10 characters').max(200);

export const createUserSchema = z.object({
  email: z.email().trim().toLowerCase(),
  fullName: z.string().trim().min(2).max(120),
  password: passwordSchema,
  locale: z.enum(['ar', 'en']).default('ar'),
  assignments: z.array(roleAssignmentSchema).max(50).default([]),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    locale: z.enum(['ar', 'en']),
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const setAssignmentsSchema = z.object({
  assignments: z.array(roleAssignmentSchema).max(50),
});
export type SetAssignmentsInput = z.infer<typeof setAssignmentsSchema>;

export interface UserAssignmentDto {
  id: string;
  roleId: string;
  roleName: string;
  allLocations: boolean;
  locationIds: string[];
}

export interface UserDto {
  id: string;
  email: string;
  fullName: string;
  locale: 'ar' | 'en';
  isActive: boolean;
  isOwner: boolean;
  lastLoginAt: string | null;
  assignments: UserAssignmentDto[];
}
