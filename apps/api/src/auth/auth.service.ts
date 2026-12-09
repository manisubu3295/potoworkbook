import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { authenticator } from 'otplib';
import { AuditService } from '../audit/audit.service';
import { config } from '../common/config';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

@Injectable()
export class AuthService {
  constructor(private prisma: PrismaService, private jwt: JwtService, private audit: AuditService) {}

  static hash(password: string) {
    return bcrypt.hash(password, 12);
  }

  static checkStrength(password: string) {
    if (!password || password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      throw fail.bad('Password is too weak.', 'Use at least 8 characters with letters and numbers.');
    }
  }

  async login(email: string, password: string, otp: string | undefined, meta: { ip?: string; device?: string }) {
    const user = await this.prisma.user.findUnique({ where: { email: (email ?? '').toLowerCase().trim() } });
    const generic = new UnauthorizedException({ message: 'Email or password is wrong.', fix: 'Check both and try again.' });
    if (!user || !user.active) {
      await this.audit.log({ email, ...meta }, 'LOGIN_FAILED', 'User', null, undefined, { reason: 'unknown or inactive' });
      throw generic;
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const mins = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      throw new UnauthorizedException({
        message: 'Too many wrong attempts. Account is locked.',
        fix: `Try again in ${mins} minute(s), or ask an Admin to unlock it.`,
      });
    }
    const ok = await bcrypt.compare(password ?? '', user.passwordHash);
    if (!ok) {
      const failed = user.failedLogins + 1;
      const lock = failed >= config.loginMaxAttempts;
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLogins: lock ? 0 : failed, lockedUntil: lock ? new Date(Date.now() + config.loginLockMinutes * 60000) : null },
      });
      await this.audit.log({ id: user.id, email: user.email, ...meta }, lock ? 'LOGIN_LOCKED' : 'LOGIN_FAILED', 'User', user.id);
      throw generic;
    }
    if (user.totpEnabled) {
      if (!otp) throw new UnauthorizedException({ message: 'Enter the 6-digit code from your authenticator app.', otpRequired: true });
      if (!user.totpSecret || !authenticator.check(otp, user.totpSecret)) {
        throw new UnauthorizedException({ message: 'The code is wrong or expired.', fix: 'Enter the current 6-digit code.', otpRequired: true });
      }
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
    await this.audit.log({ id: user.id, email: user.email, ...meta }, 'LOGIN', 'User', user.id);
    const token = await this.jwt.signAsync({ sub: user.id, role: user.role });
    return { token, expiresInMinutes: config.jwtTtlMinutes };
  }

  async me(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { districts: { include: { district: { select: { id: true, name: true, nameTa: true, code: true, entityId: true, stateCode: true } } } } },
    });
    const districts =
      u.role === 'SUPER_ADMIN'
        ? await this.prisma.district.findMany({
            where: { active: true },
            select: { id: true, name: true, nameTa: true, code: true, entityId: true, stateCode: true },
            orderBy: { name: 'asc' },
          })
        : u.districts.map((d) => d.district).sort((a, b) => a.name.localeCompare(b.name));
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      language: u.language,
      prefs: u.prefs,
      tourDone: u.tourDone,
      totpEnabled: u.totpEnabled,
      districts,
    };
  }

  async changePassword(userId: string, current: string, next: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await bcrypt.compare(current ?? '', u.passwordHash))) throw fail.bad('Current password is wrong.', 'Type your current password again.');
    AuthService.checkStrength(next);
    await this.prisma.user.update({ where: { id: userId }, data: { passwordHash: await AuthService.hash(next) } });
  }

  async totpSetup(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const secret = authenticator.generateSecret();
    await this.prisma.user.update({ where: { id: userId }, data: { totpSecret: secret, totpEnabled: false } });
    return { secret, otpauth: authenticator.keyuri(u.email, 'PO Workbook', secret) };
  }

  async totpEnable(userId: string, code: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!u.totpSecret || !authenticator.check(code, u.totpSecret)) {
      throw fail.bad('The code is wrong.', 'Enter the current code shown in your authenticator app.');
    }
    await this.prisma.user.update({ where: { id: userId }, data: { totpEnabled: true } });
  }
}
