import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { createLocationSchema, updateLocationSchema, type CreateLocationInput, type UpdateLocationInput } from '@mbr/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../rbac/require-permission.decorator';
import { LocationQuery, locationQuerySchema, LocationsService } from './locations.service';

/** Branches and standalone warehouses. */
@Controller('locations')
export class LocationsController {
  constructor(private readonly locations: LocationsService) {}

  @Get()
  @RequirePermission('locations.view')
  list(@Query(new ZodValidationPipe(locationQuerySchema)) q: LocationQuery) {
    return this.locations.list(q);
  }

  @Get(':id')
  @RequirePermission('locations.view', { locationParam: 'id' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.locations.get(id);
  }

  @Post()
  @RequirePermission('locations.create')
  create(@Body(new ZodValidationPipe(createLocationSchema)) body: CreateLocationInput) {
    return this.locations.create(body);
  }

  @Patch(':id')
  @RequirePermission('locations.update', { locationParam: 'id' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateLocationSchema)) body: UpdateLocationInput) {
    return this.locations.update(id, body);
  }
}
