import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

/** The three roles: Super Admin (support), Admin (everything) and Viewer (sees all, edits dates only). Staff is a legacy value. */
const ROLES: Role[] = ['SUPER_ADMIN', 'ADMIN', 'VIEWER'];
const roleName = (r: Role) => ({ SUPER_ADMIN: 'Super Admin', ADMIN: 'Admin', STAFF: 'Staff', VIEWER: 'Viewer' })[r];

/** Admins manage every user except Super Admins, and cannot make anyone a Super Admin. */
function assertMayAssign(actor: AuthUser, role: Role | undefined) {
  if (!role) return;
  if (!ROLES.includes(role)) throw fail.bad('Pick a role.', 'Admin or Viewer.');
  if (role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') throw fail.forbidden('Only a Super Admin can make someone a Super Admin.');
}
const publicUser = (u: any) => {
  const { passwordHash, totpSecret, ...rest } = u;
  return { ...rest, districtIds: u.districts?.map((d: any) => d.districtId) ?? [] };
};

@ApiTags('users')
@Roles('SUPER_ADMIN', 'ADMIN')
@Controller('users')
export class UsersController {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  @Get()
  async list() {
    const users = await this.prisma.user.findMany({ include: { districts: true }, orderBy: { name: 'asc' } });
    return users.map(publicUser);
  }

  @Post()
  async create(@CurrentUser() actor: AuthUser, @Body() body: { email: string; name: string; role: Role; password: string; districtIds?: string[] }) {
    if (!body.email || !body.name) throw fail.bad('Name and email are required.');
    if (!body.role) throw fail.bad('Pick a role.', 'Admin or Viewer.');
    assertMayAssign(actor, body.role);
    AuthService.checkStrength(body.password);
    const email = body.email.toLowerCase().trim();
    if (await this.prisma.user.findUnique({ where: { email } })) throw fail.conflict('A user with this email already exists.');
    const user = await this.prisma.user.create({
      data: {
        email,
        name: body.name.trim(),
        role: body.role,
        passwordHash: await AuthService.hash(body.password),
        districts: { create: (body.districtIds ?? []).map((districtId) => ({ districtId })) },
      },
      include: { districts: true },
    });
    await this.audit.log(actor, 'CREATE', 'User', user.id, null, publicUser(user));
    return publicUser(user);
  }

  @Patch(':id')
  async update(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() body: { name?: string; role?: Role; active?: boolean; districtIds?: string[]; password?: string; unlock?: boolean },
  ) {
    const old = await this.prisma.user.findUnique({ where: { id }, include: { districts: true } });
    if (!old) throw fail.notFound('User');
    if (old.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') throw fail.forbidden('A Super Admin account can be changed only by a Super Admin.');
    if (body.role && body.role !== old.role) assertMayAssign(actor, body.role);
    if (id === actor.id && ((body.role && body.role !== old.role) || body.active === false)) {
      throw fail.bad(`You cannot remove your own ${roleName(old.role)} access.`, 'Ask another admin to do it.');
    }
    if (body.password) AuthService.checkStrength(body.password);
    const user = await this.prisma.$transaction(async (tx) => {
      if (body.districtIds) {
        await tx.userDistrict.deleteMany({ where: { userId: id } });
        await tx.userDistrict.createMany({ data: body.districtIds.map((districtId) => ({ userId: id, districtId })) });
      }
      return tx.user.update({
        where: { id },
        data: {
          name: body.name,
          role: body.role,
          active: body.active,
          passwordHash: body.password ? await AuthService.hash(body.password) : undefined,
          ...(body.unlock ? { failedLogins: 0, lockedUntil: null } : {}),
        },
        include: { districts: true },
      });
    });
    await this.audit.log(actor, 'UPDATE', 'User', id, publicUser(old), { ...publicUser(user), passwordChanged: !!body.password });
    return publicUser(user);
  }
}
