import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from './audit/audit.module';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { config } from './common/config';
import { Public } from './common/decorators';
import { PrismaModule } from './common/prisma.service';
import { MastersController } from './masters/masters.controller';
import { SettingsModule } from './masters/settings.service';
import { NumberingModule } from './numbering/numbering.module';
import { StorageModule } from './storage/storage.service';
import { UsersController } from './users/users.controller';
import { FEATURE_MODULES } from './features';

@Controller()
class HealthController {
  @Public()
  @Get('health')
  health() {
    return { ok: true, time: new Date().toISOString() };
  }
}

@Module({
  imports: [
    JwtModule.register({ global: true, secret: config.jwtSecret, signOptions: { expiresIn: `${config.jwtTtlMinutes}m` } }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 600 }]),
    PrismaModule,
    AuditModule,
    StorageModule,
    SettingsModule,
    NumberingModule,
    ...FEATURE_MODULES,
  ],
  controllers: [HealthController, AuthController, UsersController, MastersController],
  providers: [AuthService, { provide: APP_GUARD, useClass: ThrottlerGuard }, { provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
