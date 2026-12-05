import { z } from 'zod';
import { PERMISSION_CODES } from '../permissions.js';

const roleFields = {
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional(),
  permissions: z.array(z.enum(PERMISSION_CODES)).max(PERMISSION_CODES.length),
};

export const createRoleSchema = z.object(roleFields);
export type CreateRoleInput = z.infer<typeof createRoleSchema>;

export const updateRoleSchema = z
  .object(roleFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;

export const copyRoleSchema = z.object({ name: roleFields.name });

export interface RoleDto {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: string[];
  userCount: number;
}

/**
 * A role granted to a user over a scope (SRS FR-RBAC-03/04): either every
 * location of the tenant, or an explicit list of branches/warehouses.
 */
export const roleAssignmentSchema = z
  .object({
    roleId: z.uuid(),
    allLocations: z.boolean(),
    locationIds: z.array(z.uuid()).max(500).default([]),
  })
  .refine((a) => a.allLocations || a.locationIds.length > 0, {
    message: 'Pick at least one branch or warehouse, or grant all locations',
    path: ['locationIds'],
  });
export type RoleAssignmentInput = z.infer<typeof roleAssignmentSchema>;
