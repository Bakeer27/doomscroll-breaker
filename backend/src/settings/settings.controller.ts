import {
  Body,
  Controller,
  Get,
  Inject,
  Put,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';

import {
  DeviceTokenGuard,
  type AuthenticatedDevice,
} from '../auth/device-token.guard';
import { CurrentDevice } from '../common/current-device.decorator';
import { SettingsDto } from './dto/settings.dto';
import { SettingsService } from './settings.service';

@Controller('settings')
@UseGuards(DeviceTokenGuard)
export class SettingsController {
  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  @Get()
  get(@CurrentDevice() device: AuthenticatedDevice) {
    return this.settings.get(device);
  }

  @Put()
  put(
    @CurrentDevice() device: AuthenticatedDevice,
    @Body(
      new ValidationPipe({
        expectedType: SettingsDto,
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    )
    input: SettingsDto,
  ) {
    return this.settings.put(device, input);
  }
}
