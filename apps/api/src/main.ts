import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { config } from './common/config';

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
  app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.enableCors({ origin: config.webOrigin, credentials: true });
  app.useBodyParser('json', { limit: '5mb' });
  app.useGlobalPipes(new ValidationPipe({ whitelist: false, transform: true }));
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('PO / WO Workbook API').setVersion('0.1.0').addBearerAuth().addCookieAuth('pow_session').build(),
  );
  SwaggerModule.setup('docs', app, doc);
  return app;
}

async function bootstrap() {
  const app = await createApp();
  await app.listen(config.port);
  // eslint-disable-next-line no-console
  console.log(`API listening on :${config.port} — OpenAPI docs at /docs`);
}

if (require.main === module) bootstrap();
