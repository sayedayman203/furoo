import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import {
  createUserSchema,
  listQuerySchema,
  setAssignmentsSchema,
  updateUserSchema,
  type CreateUserInput,
  type ListQuery,
  type SetAssignmentsInput,
  type UpdateUserInput,
} from '@mbr/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../rbac/require-permission.decorator';
import { UsersService } from './users.service';

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermission('users.view')
  list(@Query(new ZodValidationPipe(listQuerySchema)) q: ListQuery) {
    return this.users.list(q);
  }

  @Get(':id')
  @RequirePermission('users.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.get(id);
  }

  @Post()
  @RequirePermission('users.manage')
  create(@Body(new ZodValidationPipe(createUserSchema)) body: CreateUserInput) {
    return this.users.create(body);
  }

  @Patch(':id')
  @RequirePermission('users.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateUserSchema)) body: UpdateUserInput) {
    return this.users.update(id, body);
  }

  @Put(':id/assignments')
  @RequirePermission('users.manage')
  setAssignments(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(setAssignmentsSchema)) body: SetAssignmentsInput) {
    return this.users.setAssignments(id, body.assignments);
  }
}
