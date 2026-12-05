import { Body, Controller, Get, Patch } from '@nestjs/common';
import { tenantSettingsPatchSchema } from '@mbr/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../rbac/require-permission.decorator';
import { PlanService } from '../tenancy/plan.service';
import { SettingsService } from './settings.service';

@Controller()
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly plans: PlanService,
  ) {}

  /** Readable by every signed-in user: tills and screens need these values. */
  @Get('settings')
  get() {
    return this.settings.get();
  }

  @Patch('settings')
  @RequirePermission('settings.manage')
  patch(@Body(new ZodValidationPipe(tenantSettingsPatchSchema)) body: Record<string, unknown>) {
    return this.settings.patch(body);
  }

  /** Current plan, its limits and usage - drives "upgrade" prompts in the UI. */
  @Get('subscription')
  async subscription() {
    const plan = await this.plans.currentPlan();
    return {
      plan: { code: plan.code, nameEn: plan.nameEn, nameAr: plan.nameAr, features: plan.features },
      usage: await this.plans.usage(),
    };
  }
}
