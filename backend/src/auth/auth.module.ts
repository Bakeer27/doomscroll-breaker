import { Module } from '@nestjs/common';

import { DeviceTokenGuard } from './device-token.guard';

@Module({
  providers: [DeviceTokenGuard],
  exports: [DeviceTokenGuard],
})
export class AuthModule {}
