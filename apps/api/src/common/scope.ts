import { AuthUser } from './auth-user';
import { fail } from './errors';

/** Throws unless the user is scoped to the district. Every write and read of district data passes through here. */
export function assertDistrict(user: AuthUser, districtId: string | null | undefined) {
  if (!districtId) throw fail.bad('District is required.', 'Pick a district.');
  if (user.allDistricts) return;
  if (!user.districtIds.includes(districtId)) {
    throw fail.forbidden('This district is not assigned to you.', 'Ask a Super Admin to add the district to your account.');
  }
}

/** Prisma `where` fragment restricting rows to the user's districts. */
export function districtWhere(user: AuthUser, field = 'districtId'): Record<string, unknown> {
  return user.allDistricts ? {} : { [field]: { in: user.districtIds } };
}
