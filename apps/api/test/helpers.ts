import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createApp } from '../src/main';
import { PrismaService } from '../src/common/prisma.service';

export interface Ctx {
  app: INestApplication;
  prisma: PrismaService;
  http: () => any;
  login: (email: string, password: string) => Promise<string>;
  adminToken: string;
}

export async function setupApp(): Promise<Ctx> {
  const app = await createApp();
  await app.init();
  const prisma = app.get(PrismaService);
  const http = () => request(app.getHttpServer());
  const login = async (email: string, password: string) => {
    const r = await http().post('/auth/login').send({ email, password });
    if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.token as string;
  };
  const adminToken = await login('admin@test.local', 'Admin12345');
  return { app, prisma, http, login, adminToken };
}

let counter = 0;
export async function makeUser(ctx: Ctx, role: 'ADMIN' | 'STAFF' | 'VIEWER', districtCodes: string[]) {
  counter++;
  const email = `${role.toLowerCase()}${counter}-${Date.now()}@test.local`;
  const districts = await ctx.prisma.district.findMany({ where: { code: { in: districtCodes } } });
  const r = await ctx
    .http()
    .post('/users')
    .set('Authorization', `Bearer ${ctx.adminToken}`)
    // Staff is an old role the app no longer hands out; tests still cover users who have it
    .send({ email, name: `${role} ${counter}`, role: role === 'STAFF' ? 'VIEWER' : role, password: 'Passw0rd123', districtIds: districts.map((d) => d.id) });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  if (role === 'STAFF') await ctx.prisma.user.update({ where: { id: r.body.id }, data: { role: 'STAFF' } });
  const token = await ctx.login(email, 'Passw0rd123');
  return { id: r.body.id as string, email, token };
}

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
