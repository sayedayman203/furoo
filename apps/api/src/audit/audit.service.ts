import { Injectable } from '@nestjs/common';
import { listQuerySchema, type Paginated } from '@mbr/shared';
import { z } from 'zod';
import { TenantDb } from '../database/tenant-db.service';

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | null;
  locationId?: string | null;
  before?: unknown;
  after?: unknown;
}

export const auditQuerySchema = listQuerySchema.extend({
  entityType: z.string().max(40).optional(),
  entityId: z.string().max(64).optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export interface AuditLogDto {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  locationId: string | null;
  before: unknown;
  after: unknown;
  actor: { id: string; fullName: string } | null;
  createdAt: string;
}

/**
 * Append-only audit trail (FR-RBAC-05). Written in the same transaction as the
 * change it describes: if the change rolls back, so does its audit entry, and a
 * committed change always has one. The DB role cannot UPDATE or DELETE entries.
 */
@Injectable()
export class AuditService {
  constructor(private readonly tenantDb: TenantDb) {}

  async record(entry: AuditEntry): Promise<void> {
    const ctx = this.tenantDb.context();
    await ctx.trx
      .insertInto('auditLogs')
      .values({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        locationId: entry.locationId ?? null,
        before: entry.before === undefined ? null : JSON.stringify(entry.before),
        after: entry.after === undefined ? null : JSON.stringify(entry.after),
        ip: ctx.ip,
      })
      .execute();
  }

  async list(q: AuditQuery): Promise<Paginated<AuditLogDto>> {
    const db = this.tenantDb.db();
    let base = db.selectFrom('auditLogs as a');
    if (q.entityType) base = base.where('a.entityType', '=', q.entityType);
    if (q.entityId) base = base.where('a.entityId', '=', q.entityId);
    if (q.search) base = base.where('a.action', 'ilike', `%${q.search}%`);

    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .leftJoin('users as u', 'u.id', 'a.actorUserId')
        .select([
          'a.id',
          'a.action',
          'a.entityType',
          'a.entityId',
          'a.locationId',
          'a.before',
          'a.after',
          'a.createdAt',
          'u.id as actorId',
          'u.fullName as actorName',
        ])
        .orderBy('a.createdAt', 'desc')
        .orderBy('a.id', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);

    return {
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({
        id: r.id,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        locationId: r.locationId,
        before: r.before,
        after: r.after,
        actor: r.actorId ? { id: r.actorId, fullName: r.actorName ?? '' } : null,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }
}
