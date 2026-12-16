import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Query,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';

import {
  DeviceTokenGuard,
  type AuthenticatedDevice,
} from '../auth/device-token.guard';
import { CurrentDevice } from '../common/current-device.decorator';
import { SyncUsageDto } from './dto/sync-usage.dto';
import { SummaryQueryDto } from './dto/summary-query.dto';
import { UsageService } from './usage.service';

@Controller('usage')
@UseGuards(DeviceTokenGuard)
export class UsageController {
  constructor(@Inject(UsageService) private readonly usage: UsageService) {}

  @Post('sync')
  sync(
    @CurrentDevice() device: AuthenticatedDevice,
    @Body(
      new ValidationPipe({
        expectedType: SyncUsageDto,
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    )
    input: SyncUsageDto,
  ): Promise<{ synced: number }> {
    return this.usage.sync(device, input);
  }

  @Get('summary')
  summary(
    @CurrentDevice() device: AuthenticatedDevice,
    @Query(
      new ValidationPipe({
        expectedType: SummaryQueryDto,
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    )
    query: SummaryQueryDto,
  ) {
    return this.usage.summary(device, query);
  }
}
