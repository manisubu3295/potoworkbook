import { ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { config } from './common/config';
import { AppExceptionFilter } from './common/exception.filter';
import { assertProductionConfig, docsEnabled } from './common/production-check';

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
  app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.enableCors({ origin: config.webOrigin, credentials: true });
  app.useBodyParser('json', { limit: '5mb' });
  app.useGlobalFilters(new AppExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  app.useGlobalPipes(new ValidationPipe({ whitelist: false, transform: true }));
  app.enableShutdownHooks();
  // OpenAPI docs: on in development; in production only when DOCS_ENABLED=true
  if (docsEnabled()) {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('PO / WO Workbook API').setVersion('0.1.0').addBearerAuth().addCookieAuth('pow_session').build(),
    );
    SwaggerModule.setup('docs', app, doc);
  }
  return app;
}

async function bootstrap() {
  assertProductionConfig();
  const app = await createApp();
  await app.listen(config.port);
  // The web server's proxy keeps connections to the API open between requests. Node closes an idle one after
  // 5 s by default; a request sent on it as it closes fails with "Internal Server Error" (seen after the phone
  // app sits in the background and comes back). Keep idle connections longer than the proxy does.
  const server = app.getHttpServer();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  // eslint-disable-next-line no-console
  console.log(`API listening on :${config.port} — OpenAPI docs at /docs`);
}

if (require.main === module) bootstrap();
