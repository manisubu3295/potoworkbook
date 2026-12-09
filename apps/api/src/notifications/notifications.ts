import { Body, Controller, Get, Global, Injectable, Logger, Module, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { config } from '../common/config';

/** Phone / browser push is on when VAPID keys are set (generate once with: npx web-push generate-vapid-keys). */
export const pushEnabled = () => !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);

/** In-app notifications, plus email when SMTP_URL is set, plus phone/browser push when VAPID keys are set. */
@Injectable()
export class NotificationsService {
  private log = new Logger('Notifications');
  constructor(private prisma: PrismaService) {}

  async notify(userIds: string[], type: string, title: string, body?: string, link?: string) {
    const ids = [...new Set(userIds)].filter(Boolean);
    if (!ids.length) return;
    await this.prisma.notification.createMany({ data: ids.map((userId) => ({ userId, type, title, body, link })) });
    if (process.env.SMTP_URL) {
      const users = await this.prisma.user.findMany({ where: { id: { in: ids }, active: true }, select: { email: true } });
      await this.mail(users.map((u) => u.email), title, `${body ?? ''}\n\n${link ? config.publicWebUrl + link : ''}`).catch(() => undefined);
    }
    if (pushEnabled()) await this.push(ids, { title, body: body ?? '', link: link ?? '/' }).catch((e) => this.log.warn(`Push failed: ${e.message}`));
  }

  private async push(userIds: string[], payload: { title: string; body: string; link: string }) {
    const subs = await this.prisma.pushSubscription.findMany({ where: { userId: { in: userIds } } });
    if (!subs.length) return;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const webpush = require('web-push');
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.org', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    await Promise.all(
      subs.map((s) =>
        webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys as any }, JSON.stringify(payload), { TTL: 3600 }).catch(async (e: any) => {
          // the browser dropped the subscription: forget it
          if (e.statusCode === 404 || e.statusCode === 410) await this.prisma.pushSubscription.delete({ where: { id: s.id } }).catch(() => undefined);
        }),
      ),
    );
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

  /** Public VAPID key for the browser, or null when push is not set up on this server. */
  @Get('push-key')
  pushKey() {
    return { publicKey: pushEnabled() ? process.env.VAPID_PUBLIC_KEY : null };
  }

  @Post('push/subscribe')
  async subscribe(@CurrentUser() u: AuthUser, @Body() body: { endpoint: string; keys: { p256dh: string; auth: string } }) {
    if (!/^https:\/\//.test(body?.endpoint ?? '') || !body.keys?.p256dh || !body.keys?.auth) return { ok: false };
    await this.prisma.pushSubscription.upsert({
      where: { endpoint: body.endpoint },
      create: { userId: u.id, endpoint: body.endpoint, keys: { p256dh: body.keys.p256dh, auth: body.keys.auth } },
      update: { userId: u.id, keys: { p256dh: body.keys.p256dh, auth: body.keys.auth } },
    });
    return { ok: true };
  }

  @Post('push/unsubscribe')
  async unsubscribe(@CurrentUser() u: AuthUser, @Body() body: { endpoint: string }) {
    await this.prisma.pushSubscription.deleteMany({ where: { userId: u.id, endpoint: body?.endpoint ?? '' } });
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
