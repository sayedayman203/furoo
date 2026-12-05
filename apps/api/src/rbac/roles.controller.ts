import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { copyRoleSchema, createRoleSchema, PERMISSION_MODULES, updateRoleSchema, type CreateRoleInput, type UpdateRoleInput } from '@mbr/shared';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { TenantDb } from '../database/tenant-db.service';
import { RequirePermission } from './require-permission.decorator';
import { RolesService } from './roles.service';

@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermission('roles.view')
  list() {
    return this.roles.list();
  }

  @Get(':id')
  @RequirePermission('roles.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.roles.get(id);
  }

  @Post()
  @RequirePermission('roles.manage')
  create(@Body(new ZodValidationPipe(createRoleSchema)) body: CreateRoleInput) {
    return this.roles.create(body);
  }

  @Patch(':id')
  @RequirePermission('roles.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateRoleSchema)) body: UpdateRoleInput) {
    return this.roles.update(id, body);
  }

  @Post(':id/copy')
  @RequirePermission('roles.manage')
  copy(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(copyRoleSchema)) body: z.infer<typeof copyRoleSchema>) {
    return this.roles.copy(id, body.name);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('roles.manage')
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.roles.remove(id);
  }
}

/** The permission catalogue, grouped by module, for the role editor. */
@Controller('permissions')
export class PermissionsController {
  constructor(private readonly tenantDb: TenantDb) {}

  @Get()
  @RequirePermission('roles.view')
  async catalogue() {
    const rows = await this.tenantDb.db().selectFrom('permissions').selectAll().orderBy('milestone').orderBy('code').execute();
    return Object.entries(PERMISSION_MODULES).map(([module, label]) => ({
      module,
      nameEn: label.en,
      nameAr: label.ar,
      permissions: rows.filter((r) => r.module === module),
    }));
  }
}
