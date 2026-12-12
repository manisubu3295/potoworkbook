import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { AuthUser } from '../common/auth-user';
import { PUBLIC_KEY, ROLES_KEY } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

export const SESSION_COOKIE = 'pow_session';

export function readToken(req: any): string | null {
  const h: string | undefined = req.headers?.authorization;
  if (h?.startsWith('Bearer ')) return h.slice(7);
  const cookie: string | undefined = req.headers?.cookie;
  if (cookie) {
    const m = cookie
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    if (m) {
      try {
        return decodeURIComponent(m.slice(SESSION_COOKIE.length + 1));
      } catch {
        return null; // a damaged cookie counts as signed out
      }
    }
  }
  return null;
}

/** Global guard: verifies the session token, loads the user with district scope, then checks @Roles. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private jwt: JwtService, private prisma: PrismaService, private reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;
    const req = ctx.switchToHttp().getRequest();
    const token = readToken(req);
    if (!token) throw new UnauthorizedException({ message: 'Please sign in.', fix: 'Your session has ended. Sign in again.' });
    let payload: { sub: string };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException({ message: 'Your session has expired.', fix: 'Sign in again.' });
    }
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub }, include: { districts: true } });
    if (!user || !user.active) throw new UnauthorizedException({ message: 'Account is not active.', fix: 'Contact a Super Admin.' });
    const authUser: AuthUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      allDistricts: user.role === 'SUPER_ADMIN',
      districtIds: user.districts.map((d) => d.districtId),
      ip: (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip,
      device: req.headers['user-agent'],
    };
    req.user = authUser;
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (roles?.length && !roles.includes(user.role)) throw fail.forbidden();
    return true;
  }
}
