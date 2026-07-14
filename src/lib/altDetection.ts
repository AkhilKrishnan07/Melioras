// Heuristic alt-account detection for admins, built purely from completed
// TradeSession value totals (see lib/tradeValue.ts). These are LEADS for a
// human to review, not proof — thresholds are tuned in lib/constants.ts to
// favor fewer false positives over catching everything.
//
// Two patterns:
//   lopsided_pair — one account has repeatedly given another far more value
//                   than it received (classic "dump loot on my alt")
//   fan_in        — several DIFFERENT accounts each show that same lopsided
//                   pattern toward one receiver (a farm feeding one "main")
import { GAME } from './constants';
import { prisma } from './db';

export interface AltFlag {
  type: 'lopsided_pair' | 'fan_in';
  severity: 'low' | 'medium' | 'high';
  primaryUserId: string; // the account most worth investigating first
  relatedUserIds: string[]; // everyone else involved
  giveValue: number;
  receiveValue: number;
  tradeCount: number;
  detail: string; // plain text — caller is responsible for HTML-escaping
}

interface PairFlow {
  fromId: string;
  toId: string;
  totalValue: number;
  tradeCount: number;
}

async function computePairFlows(): Promise<PairFlow[]> {
  const sessions = await prisma.tradeSession.findMany({
    where: { status: 'completed' },
    select: { initiatorId: true, targetId: true, initiatorValue: true, targetValue: true },
  });
  const map = new Map<string, PairFlow>();
  const add = (fromId: string, toId: string, value: number) => {
    if (value <= 0) return;
    const key = `${fromId}->${toId}`;
    const existing = map.get(key);
    if (existing) {
      existing.totalValue += value;
      existing.tradeCount += 1;
    } else {
      map.set(key, { fromId, toId, totalValue: value, tradeCount: 1 });
    }
  };
  for (const s of sessions) {
    add(s.initiatorId, s.targetId, s.initiatorValue);
    add(s.targetId, s.initiatorId, s.targetValue);
  }
  return [...map.values()];
}

export async function computeAltFlags(): Promise<AltFlag[]> {
  const flows = await computePairFlows();
  const byKey = new Map(flows.map((f) => [`${f.fromId}->${f.toId}`, f]));
  const flags: AltFlag[] = [];

  // --- Lopsided pairs ---
  const checked = new Set<string>();
  for (const flow of flows) {
    const directionKey = `${flow.fromId}->${flow.toId}`;
    if (checked.has(directionKey)) continue;
    checked.add(directionKey);

    if (flow.totalValue < GAME.altMinTradeValue || flow.tradeCount < GAME.altLopsidedMinTrades) continue;
    const reverse = byKey.get(`${flow.toId}->${flow.fromId}`);
    const receivedBack = reverse?.totalValue ?? 0;
    const ratio = flow.totalValue / Math.max(1, receivedBack);
    if (ratio < GAME.altLopsidedRatio) continue;

    flags.push({
      type: 'lopsided_pair',
      severity: ratio >= GAME.altLopsidedRatio * 3 ? 'high' : ratio >= GAME.altLopsidedRatio * 1.5 ? 'medium' : 'low',
      primaryUserId: flow.fromId,
      relatedUserIds: [flow.toId],
      giveValue: flow.totalValue,
      receiveValue: receivedBack,
      tradeCount: flow.tradeCount,
      detail: `Gave ~${flow.totalValue.toLocaleString()} pts across ${flow.tradeCount} trade(s), received back only ~${receivedBack.toLocaleString()} pts (${ratio.toFixed(1)}:1 ratio).`,
    });
  }

  // --- Fan-in: many senders, each lopsided toward the same receiver ---
  const bySenderToReceiver = new Map<string, { senderId: string; value: number; trades: number }[]>();
  for (const flow of flows) {
    if (flow.totalValue < GAME.altFanInMinValuePerSender) continue;
    const reverse = byKey.get(`${flow.toId}->${flow.fromId}`);
    const ratio = flow.totalValue / Math.max(1, reverse?.totalValue ?? 0);
    if (ratio < GAME.altFanInRatio) continue;
    if (!bySenderToReceiver.has(flow.toId)) bySenderToReceiver.set(flow.toId, []);
    bySenderToReceiver.get(flow.toId)!.push({ senderId: flow.fromId, value: flow.totalValue, trades: flow.tradeCount });
  }
  for (const [receiverId, senders] of bySenderToReceiver) {
    if (senders.length < GAME.altFanInMinSenders) continue;
    const totalValue = senders.reduce((sum, s) => sum + s.value, 0);
    const totalTrades = senders.reduce((sum, s) => sum + s.trades, 0);
    flags.push({
      type: 'fan_in',
      severity: senders.length >= GAME.altFanInMinSenders * 2 ? 'high' : 'medium',
      primaryUserId: receiverId,
      relatedUserIds: senders.map((s) => s.senderId),
      giveValue: totalValue,
      receiveValue: 0,
      tradeCount: totalTrades,
      detail: `Received lopsided value from ${senders.length} different accounts: ${senders
        .map((s) => `${s.senderId} (~${s.value.toLocaleString()} pts / ${s.trades} trade(s))`)
        .join(', ')}.`,
    });
  }

  const order = { high: 0, medium: 1, low: 2 };
  return flags.sort((a, b) => order[a.severity] - order[b.severity]);
}
