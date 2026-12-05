import { Global, Module } from '@nestjs/common';
import { CountersService } from './counters.service';
import { PlanService } from './plan.service';

@Global()
@Module({ providers: [PlanService, CountersService], exports: [PlanService, CountersService] })
export class TenancyModule {}
