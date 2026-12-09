/* Idempotent seed: entity, states, 38 Tamil Nadu districts, units, tax rates, super admin, default template. */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { GST_STATE_CODES, TAMIL_NADU_DISTRICTS } from '@pow/core';
import { DEFAULT_TEMPLATE_CONFIG } from '../src/templates/default-template';

export async function seed(prisma: PrismaClient, opts: { adminEmail?: string; adminPassword?: string; quiet?: boolean } = {}) {
  for (const [code, name] of Object.entries(GST_STATE_CODES)) {
    await prisma.state.upsert({ where: { code }, create: { code, name }, update: {} });
  }

  const entity = await prisma.entity.upsert({
    where: { shortCode: 'AV' },
    create: {
      name: 'Amrita Vidyalayam',
      shortCode: 'AV',
      trustLine: 'Managed by Mata Amritanandamayi Math',
      address: 'Tamil Nadu',
      stateCode: '33',
      signatory: 'Authorised Signatory',
    },
    update: {},
  });

  for (const d of TAMIL_NADU_DISTRICTS) {
    await prisma.district.upsert({
      where: { entityId_code: { entityId: entity.id, code: d.code } },
      create: { entityId: entity.id, name: d.name, nameTa: d.nameTa, code: d.code, stateCode: '33' },
      update: {},
    });
  }

  const units: [string, string][] = [
    ['NOS', 'Numbers'], ['MTR', 'Metre'], ['KG', 'Kilogram'], ['LTR', 'Litre'], ['DAY', 'Day'],
    ['HR', 'Hour'], ['CFT', 'Cubic feet'], ['SQFT', 'Square feet'], ['BAG', 'Bag'], ['LS', 'Lump sum'],
  ];
  for (const [code, name] of units) await prisma.unit.upsert({ where: { code }, create: { code, name }, update: {} });
  for (const rate of [0, 5, 12, 18, 28]) await prisma.taxRate.upsert({ where: { rate }, create: { rate }, update: {} });

  const email = (opts.adminEmail ?? process.env.SEED_ADMIN_EMAIL ?? 'admin@example.org').toLowerCase();
  const password = opts.adminPassword ?? process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe!2026';
  await prisma.user.upsert({
    where: { email },
    create: { email, name: 'Super Admin', role: 'SUPER_ADMIN', passwordHash: await bcrypt.hash(password, 12) },
    update: {},
  });

  const tpl = await prisma.headerTemplate.findFirst({ where: { entityId: entity.id, isDefault: true } });
  if (!tpl) {
    await prisma.headerTemplate.create({
      data: {
        entityId: entity.id,
        name: 'Standard (navy)',
        isDefault: true,
        versions: { create: { version: 1, config: DEFAULT_TEMPLATE_CONFIG as any } },
      },
    });
  }

  await prisma.setting.upsert({
    where: { key: 'extraction' },
    create: { key: 'extraction', value: { mode: 'RULES_THEN_AI', tolerance: 1, confidenceThreshold: 0.8, aiEnabled: true } },
    update: {},
  });

  if (!opts.quiet) {
    // eslint-disable-next-line no-console
    console.log(`Seeded entity ${entity.shortCode}, ${TAMIL_NADU_DISTRICTS.length} districts, admin ${email}`);
  }
  return entity;
}

if (require.main === module) {
  const prisma = new PrismaClient();
  seed(prisma)
    .then(() => prisma.$disconnect())
    .catch(async (e) => {
      console.error(e);
      await prisma.$disconnect();
      process.exit(1);
    });
}
