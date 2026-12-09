import { Controller, Get, Global, Injectable, Module, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { config } from '../common/config';

/** In-app notifications, plus email when SMTP_URL is set. */
@Injectable()
export class NotificationsService {
  constructor(private prisma: PrismaService) {}

  async notify(userIds: string[], type: string, title: string, body?: string, link?: string) {
    const ids = [...new Set(userIds)].filter(Boolean);
    if (!ids.length) return;
    await this.prisma.notification.createMany({ data: ids.map((userId) => ({ userId, type, title, body, link })) });
    if (process.env.SMTP_URL) {
      const users = await this.prisma.user.findMany({ where: { id: { in: ids }, active: true }, select: { email: true } });
      await this.mail(users.map((u) => u.email), title, `${body ?? ''}\n\n${link ? config.publicWebUrl + link : ''}`).catch(() => undefined);
    }
  }

  /** Admins (and super admins) who cover a district. */
  async approversFor(districtId: string) {
    const users = await this.prisma.user.findMany({
      where: { active: true, OR: [{ role: 'SUPER_ADMIN' }, { role: 'ADMIN', districts: { some: { districtId } } }] },
      select: { id: true },
    });
    return users.map((u) => u.id);
  }

  private async mail(to: string[], subject: string, text: string) {
    if (!to.length) return;
    // nodemailer is optional; loaded lazily so dev setups without SMTP need nothing.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const nodemailer = require('nodemailer');
    const t = nodemailer.createTransport(process.env.SMTP_URL);
    await t.sendMail({ from: process.env.MAIL_FROM, to, subject, text });
  }
}

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private prisma: PrismaService) {}

  @Get()
  list(@CurrentUser() u: AuthUser) {
    return this.prisma.notification.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'desc' }, take: 50 });
  }

  @Get('unread-count')
  async unread(@CurrentUser() u: AuthUser) {
    return { count: await this.prisma.notification.count({ where: { userId: u.id, read: false } }) };
  }

  @Post(':id/read')
  async read(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.prisma.notification.updateMany({ where: { id, userId: u.id }, data: { read: true } });
    return { ok: true };
  }

  @Post('read-all')
  async readAll(@CurrentUser() u: AuthUser) {
    await this.prisma.notification.updateMany({ where: { userId: u.id, read: false }, data: { read: true } });
    return { ok: true };
  }
}

@Global()
@Module({ providers: [NotificationsService], controllers: [NotificationsController], exports: [NotificationsService] })
export class NotificationsModule {}
