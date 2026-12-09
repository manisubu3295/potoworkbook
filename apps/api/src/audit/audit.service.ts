import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../common/auth-user';
import { PrismaService } from '../common/prisma.service';

type Tx = Prisma.TransactionClient | PrismaService;

const clean = (v: unknown) => (v === undefined ? undefined : (JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))) as Prisma.InputJsonValue));

@Injectable()
export class AuditService {
  constructor(private prisma: PrismaService) {}

  /** Append one audit row. Pass `tx` to write inside the caller's transaction. */
  async log(
    user: Partial<AuthUser> | null,
    action: string,
    entityType: string,
    entityId: string | null,
    oldValue?: unknown,
    newValue?: unknown,
    tx?: Tx,
  ) {
    const db = tx ?? this.prisma;
    await db.auditLog.create({
      data: {
        userId: user?.id ?? null,
        userEmail: user?.email ?? null,
        action,
        entityType,
        entityId,
        ip: user?.ip ?? null,
        device: user?.device?.slice(0, 250) ?? null,
        oldValue: clean(oldValue),
        newValue: clean(newValue),
      },
    });
  }
}

