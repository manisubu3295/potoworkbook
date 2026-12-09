import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsEmail, IsIn, IsObject, IsOptional, IsString } from 'class-validator';
import { Response } from 'express';
import { AuthUser } from '../common/auth-user';
import { config } from '../common/config';
import { CurrentUser, Public } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { SESSION_COOKIE } from './auth.guard';
import { AuthService } from './auth.service';

class LoginDto {
  @IsEmail() email!: string;
  @IsString() password!: string;
  @IsOptional() @IsString() otp?: string;
}

class PrefsDto {
  @IsOptional() @IsIn(['en', 'ta']) language?: string;
  @IsOptional() @IsObject() prefs?: Record<string, unknown>;
  @IsOptional() @IsBoolean() tourDone?: boolean;
}

class PasswordDto {
  @IsString() current!: string;
  @IsString() next!: string;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService, private prisma: PrismaService) {}

  @Public()
  @Throttle({ default: { limit: Number(process.env.LOGIN_RATE_LIMIT ?? 10), ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: any, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.login(dto.email, dto.password, dto.otp, {
      ip: (req.headers['x-forwarded-for'] as string)?.split(',')[0] || req.ip,
      device: req.headers['user-agent'],
    });
    res.cookie(SESSION_COOKIE, result.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.env === 'production',
      maxAge: result.expiresInMinutes * 60_000,
      path: '/',
    });
    return result;
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }

  /** Remember smart defaults (last district, site, vendor, template, unit), language and tour state. */
  @Patch('me')
  async updateMe(@CurrentUser() user: AuthUser, @Body() dto: PrefsDto) {
    const current = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        language: dto.language ?? undefined,
        tourDone: dto.tourDone ?? undefined,
        prefs: dto.prefs ? ({ ...(current.prefs as object), ...dto.prefs } as object) : undefined,
      },
    });
    return this.auth.me(user.id);
  }

  @Post('password')
  @HttpCode(200)
  async password(@CurrentUser() user: AuthUser, @Body() dto: PasswordDto) {
    await this.auth.changePassword(user.id, dto.current, dto.next);
    return { ok: true };
  }

  @Post('2fa/setup')
  totpSetup(@CurrentUser() user: AuthUser) {
    return this.auth.totpSetup(user.id);
  }

  @Post('2fa/enable')
  @HttpCode(200)
  async totpEnable(@CurrentUser() user: AuthUser, @Body('code') code: string) {
    await this.auth.totpEnable(user.id, code);
    return { ok: true };
  }
}
