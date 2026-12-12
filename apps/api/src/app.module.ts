import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { SkipThrottle, ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from './audit/audit.module';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { config } from './common/config';
import { Public } from './common/decorators';
import { UserThrottlerGuard } from './common/throttle.guard';
import { PrismaModule, PrismaService } from './common/prisma.service';
import { MastersController } from './masters/masters.controller';
import { SettingsModule } from './masters/settings.service';
import { NumberingModule } from './numbering/numbering.module';
import { StorageModule } from './storage/storage.service';
import { UsersController } from './users/users.controller';
import { FEATURE_MODULES } from './features';

@Controller()
class HealthController {
  constructor(private prisma: PrismaService) {}

  /** Liveness and readiness: the database must answer. Used by Docker and the load balancer. */
  @Public()
  @SkipThrottle()
  @Get('health')
  async health() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { ok: true, db: true, time: new Date().toISOString() };
    } catch {
      throw new ServiceUnavailableException({ ok: false, db: false, message: 'The database is not answering.' });
    }
  }
}

@Module({
  imports: [
    JwtModule.register({ global: true, secret: config.jwtSecret, signOptions: { expiresIn: `${config.jwtTtlMinutes}m` } }),
    // requests per minute for each signed-in user (or each address when not signed in)
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 600) }]),
    PrismaModule,
    AuditModule,
    StorageModule,
    SettingsModule,
    NumberingModule,
    ...FEATURE_MODULES,
  ],
  controllers: [HealthController, AuthController, UsersController, MastersController],
  providers: [AuthService, { provide: APP_GUARD, useClass: UserThrottlerGuard }, { provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
