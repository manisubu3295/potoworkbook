import { Role } from '@prisma/client';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** district ids this user may act on. Super Admin: all. */
  districtIds: string[];
  allDistricts: boolean;
  ip?: string;
  device?: string;
}

export const ROLE_RANK: Record<Role, number> = { VIEWER: 0, STAFF: 1, ADMIN: 2, SUPER_ADMIN: 3 };
export const isAdmin = (u: AuthUser) => u.role === 'ADMIN' || u.role === 'SUPER_ADMIN';
