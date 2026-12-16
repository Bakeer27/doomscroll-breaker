import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';

import { configureApplication } from './configure-application';
import type { ValidatedEnvironment } from './config/environment';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  configureApplication(app);
  const config = app.get(ConfigService<ValidatedEnvironment, true>);
  await app.listen(config.get('PORT', { infer: true }), '127.0.0.1');
}

void bootstrap();
