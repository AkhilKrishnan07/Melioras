// Insert-only audit trail for the admin panel. Every mutating admin route
// calls logAdminAction so there's a record of who changed what — viewable
// only by SUPER_ADMINS (src/config.ts), a tighter allowlist than the general
// BOT_ADMINS who can take the actions being logged.
import { prisma } from './db';

export async function logAdminAction(
  actorId: string,
  action: string,
  detail: string,
  targetId?: string,
): Promise<void> {
  await prisma.adminAuditLog.create({ data: { actorId, action, targetId, detail } });
}
