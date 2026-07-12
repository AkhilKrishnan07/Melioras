// Karuta-style card conditions, rolled once when a card is claimed/minted.
// Odds match Karuta's published distribution (10/20/40/20/10).
export type Condition = 'damaged' | 'poor' | 'good' | 'excellent' | 'mint';

export interface ConditionInfo {
  key: Condition;
  label: string;
  stars: string;
  weight: number;
}

export const CONDITIONS: Record<Condition, ConditionInfo> = {
  damaged: { key: 'damaged', label: 'Damaged', stars: '☆☆☆☆', weight: 10 },
  poor: { key: 'poor', label: 'Poor', stars: '★☆☆☆', weight: 20 },
  good: { key: 'good', label: 'Good', stars: '★★☆☆', weight: 40 },
  excellent: { key: 'excellent', label: 'Excellent', stars: '★★★☆', weight: 20 },
  mint: { key: 'mint', label: 'Mint', stars: '★★★★', weight: 10 },
};

const TOTAL_WEIGHT = Object.values(CONDITIONS).reduce((s, c) => s + c.weight, 0);

export function rollCondition(): Condition {
  let roll = Math.random() * TOTAL_WEIGHT;
  for (const info of Object.values(CONDITIONS)) {
    roll -= info.weight;
    if (roll <= 0) return info.key;
  }
  return 'good';
}

/** Safe lookup that tolerates bad data in the DB. */
export function conditionInfo(condition: string): ConditionInfo {
  return CONDITIONS[condition as Condition] ?? CONDITIONS.good;
}

export const CONDITION_ORDER: Condition[] = ['damaged', 'poor', 'good', 'excellent', 'mint'];

/** The next tier up, or null if already mint. */
export function nextCondition(condition: string): Condition | null {
  const index = CONDITION_ORDER.indexOf(condition as Condition);
  if (index === -1 || index === CONDITION_ORDER.length - 1) return null;
  return CONDITION_ORDER[index + 1];
}
