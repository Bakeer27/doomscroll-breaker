import { Controller, Inject, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { DevicesService } from './devices.service';

@Controller('devices')
export class DevicesController {
  constructor(
    @Inject(DevicesService) private readonly devices: DevicesService,
  ) {}

  @Post('register')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  register(): Promise<{ deviceId: string; token: string }> {
    return this.devices.register();
  }
}
