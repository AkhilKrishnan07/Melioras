// Daily reward claim — shared by the /daily command and the website's claim
// button so both credit the exact same wallet and honor the same PST reset.
import { User } from '@prisma/client';
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { isSandbox } from './sandbox';
import { formatDuration, msUntilPstMidnight, sameDayPst } from './time';

export interface DailyResult {
  ok: boolean;
  message: string;
  /** Updated wallet on success — lets callers render a fresh balance. */
  user?: User;
}

/** Claim today's daily. Sandbox testers ignore the once-a-day gate entirely. */
export async function claimDaily(userId: string): Promise<DailyResult> {
  const user = await ensureUser(userId);

  if (!(await isSandbox(userId)) && user.lastDaily && sameDayPst(user.lastDaily, new Date())) {
    return {
      ok: false,
      message: `You already claimed today — dailies reset at midnight PST, in ${formatDuration(msUntilPstMidnight())}.`,
    };
  }

  const updated = await prisma.user.update({
    where: { id: userId },
    data: {
      tickets: { increment: GAME.dailyTickets },
      balance: { increment: GAME.dailyDust },
      gems: { increment: GAME.dailyGems },
      lastDaily: new Date(),
    },
  });

  return {
    ok: true,
    message: `Claimed +${GAME.dailyTickets} ${GAME.ticketName}, +${GAME.dailyDust} ${GAME.dustName}, +${GAME.dailyGems} ${GAME.gemName}!`,
    user: updated,
  };
}
