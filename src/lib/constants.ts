// Central tuning knobs for the game economy. Adjust freely — everything
// that affects game balance lives here.
//
// Two currencies, Karuta-style:
//   Tickets  🎟️ — acquisition currency: earned from dailies, battle wins, and
//                 clan season payouts; spent on pulls, bought drops, clans.
//   Stardust ✨ — material currency ("dust"): earned by burning cards and from
//                 battles; spent on repairs and condition upgrades.
export const GAME = {
  ticketName: 'Tickets',
  ticketSymbol: '🎟️', // 🎟️
  dustName: 'Stardust',
  dustSymbol: '✨', // ✨
  gemName: 'Gems',
  gemSymbol: '💎', // 💎

  dailyTickets: 5,
  dailyDust: 200,
  dailyGems: 1, // dailies reset at midnight PST (see lib/time.ts)

  pullCostTickets: 1,

  // Ticket-bought extra drops (/drop)
  dropCostTickets: 2,
  dropBuyerGraceSec: 8, // buyer's exclusive grab window

  // Per-user cooldown between grabbing dropped cards (seconds)
  grabCooldownSec: 300,

  // Gacha wish: roll this many candidates and let the player pick one.
  wishChoices: 3,

  // Cards per drop and how long the drop stays claimable
  dropSize: 3,
  dropLifetimeSec: 90,

  collectionPageSize: 10,

  // Battles
  battleRewardWinTickets: 2,
  battleRewardWinDust: 150,
  battleRewardLossDust: 75,
  battleCooldownMin: 30,
  battleDurabilityLossWin: 8,
  battleDurabilityLossLoss: 15,
  battleMaxStrikes: 24,

  // Repairing injured/worn cards (dust per missing durability point)
  repairCostPerPoint: 5,

  // Condition upgrading: dust cost to REACH each tier
  upgradeCost: { poor: 250, good: 500, excellent: 1500, mint: 4000 } as Record<string, number>,

  // Burning cards for dust: base by rarity × condition multiplier
  burnDustByRarity: { c: 50, r: 150, sr: 400, ssr: 1000, ur: 2500 } as Record<string, number>,
  burnConditionMult: { damaged: 0.5, poor: 0.75, good: 1, excellent: 1.25, mint: 1.5 } as Record<string, number>,
  burnMorphMult: 3, // morphs are rare — burning one pays triple

  // Morphs: rare color-variant cards rolled at mint (see lib/morph.ts)
  morphChance: 0.03,

  // Dyes (Karuta-style): buy a random one with gems — random color + pattern,
  // unique every time, with a rare "mystic" roll. See lib/dyeGen.ts.
  dyeCostGems: 3,
  mysticDyeChance: 0.01, // 1 in 100

  // Clans
  clanCreateCostTickets: 25,
  clanWarPointsWin: 10,
  clanWarPointsLoss: 2,

  // War seasons (weekly; top clans' members are paid, then scores reset)
  seasonLengthDays: 7,
  seasonRewardTickets: [30, 15, 8], // per member, for 1st/2nd/3rd place clans
  seasonRewardGems: [20, 10, 5], // per member, for 1st/2nd/3rd place clans

  // Wishlists
  wishlistMax: 10,
  wishlistPingMax: 10,

  // Ranked matchmaking (see lib/rank.ts + lib/matchmaking.ts). Battles auto-
  // simulate, so the matchmaker pairs similar-MMR queued players and resolves
  // headlessly. MMR is hidden; a coarse rank tier is what players see.
  rankedStartMmr: 1000,
  rankedProvisionalMatches: 10, // higher K (faster calibration) until this many ranked games
  rankedKProvisional: 64,
  rankedKBase: 32,
  rankedWinTickets: 1, // small incentive; ranked is mainly about rank
  // Async "ghost" matchmaking (see lib/matchmaking.ts): a queued player fights a
  // SNAPSHOT of a similar-MMR player who has queued THIS SEASON. Matches resolve
  // instantly — no waiting on a live opponent. Only the active player's rating
  // moves; the ghost is frozen (percentile tiers make absolute drift harmless).
  rankedMatchBaseWindow: 150, // initial ± MMR search width for a ghost opponent
  rankedMatchMaxWindow: 1200, // widen the search up to this before taking the nearest ghost
  // Self-tuned parameters (the tuner nudges the search window narrower when too
  // many matches are stomps, and the K-factor from how (un)calibrated ratings are):
  mmBaseWindow: 150, // starting MMR search window (mirrors rankedMatchBaseWindow; tuner adjusts this)
  mmMaxWindow: 1200,
  mmBlowoutMarginPct: 0.6, // winner keeping >60% HP counts as a lopsided "stomp"
  mmTuneEveryMatches: 8, // re-tune after this many completed ranked matches
  // Ranked seasons: reward schedules are per-season JSON (data/rankedSeasons.json);
  // this knob controls the between-season soft reset: newMmr = 1000 + (mmr-1000)×carryover
  rankedSeasonCarryover: 0.5,
  // Percentile-learned rank tiers (see lib/rank.ts). Tier cutoffs auto-adjust
  // (EMA) toward these population percentiles so the distribution self-corrects:
  // e.g. master ≈ top 1%, diamond ≈ top 10%, ... bronze ≈ top 90%, below = Unranked.
  rankTierPercentiles: { bronze: 0.1, silver: 0.3, gold: 0.5, platinum: 0.8, diamond: 0.9, master: 0.99 } as Record<string, number>,
  rankThresholdEma: 0.25, // how fast a learned cutoff moves toward its target percentile each recompute
  rankThresholdMinSample: 15, // keep the seed cutoffs until at least this many ranked players exist

  // Card leveling (/train minigames — see src/lib/minigames/ and data/training.json)
  maxCardLevel: 10,
  trainBaseCostDust: 100, // cost = base × current level, so each level costs more
  levelPowerBonus: 4, // flat power per level above 1
  levelAtkPct: 0.04, // additional ATK multiplier per level above 1 (+36% at Lv10)

  // Flexible trading (see lib/tradeSession.ts) — build-your-offer sessions
  tradeSessionMinutes: 10,
  tradeMaxItemsPerSide: 15,

  // Async battle challenges from the website (see lib/battleChallenge.ts) —
  // Discord challenges stay open forever (stateless buttons); web challenges
  // are a DB row, so they need an explicit expiry for hygiene.
  battleChallengeExpireMinutes: 60,

  // Marketplace (see lib/market.ts). List a card for a fixed price; buyer pays,
  // seller receives price minus a fee that's burned from the economy (a sink).
  marketFeePct: 0.05, // 5% cut removed on sale — keeps currency from inflating
  marketMinPrice: 1,
  marketMaxPrice: 1_000_000,
  marketMaxListingsPerUser: 20,
  marketBrowsePageSize: 10,

  // Heuristic "points" scale for admin alt-account detection ONLY (see
  // lib/tradeValue.ts, lib/altDetection.ts) — never used for gameplay.
  // 1 point ≈ 1 Stardust; card values reuse burnValue() on the same scale.
  tradeValueTicket: 50,
  tradeValueGem: 300,

  // Alt-account flag thresholds (see lib/altDetection.ts) — tunable; err
  // toward fewer false positives since flags are just leads for a human.
  altMinTradeValue: 500, // ignore near-worthless trades when computing ratios
  altLopsidedRatio: 8, // A gave B >= 8x what B gave back
  altLopsidedMinTrades: 2, // ...across at least this many completed trades
  altFanInMinSenders: 3, // N distinct accounts feeding one receiver lopsidedly
  altFanInRatio: 5,
  altFanInMinValuePerSender: 300,

  // Release queue (lib/releaseQueue.ts) — staged event-card batches.
  releaseMaxImageBytes: 4 * 1024 * 1024, // per staged portrait, decoded
  releaseMaxCardsPerBatch: 100,
  releaseMaxOpenBatches: 20,
  releaseTickMs: 60_000, // scheduled-release ticker interval (shard 0)
  releaseStaleLeaseMs: 5 * 60_000, // 'releasing' older than this = crashed, resume
  releaseScheduleTz: 'America/Los_Angeles', // default tz for schedule input
} as const;
