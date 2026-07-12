// The in-depth "How to Play" guide. Numbers are interpolated from the live
// game constants, so the tutorial always matches the actual configuration.
import { GAME } from '../lib/constants';
import { CONDITIONS } from '../lib/condition';
import { allBanners, allDyes, allFrames } from '../lib/cosmetics';
import { RARITIES, Rarity } from '../lib/rarity';
import { rarityColor } from './layout';

export function guidePage(): string {
  const rarityRows = (Object.keys(RARITIES) as Rarity[])
    .map(
      (key) =>
        `<tr><td><span class="chip" style="--rar:${rarityColor(key)}">${RARITIES[key].short}</span> ${RARITIES[key].label}</td>
         <td>${RARITIES[key].weight}%</td><td>${RARITIES[key].basePower}</td></tr>`,
    )
    .join('');

  const conditionRows = Object.values(CONDITIONS)
    .map((c) => `<tr><td>${c.stars} ${c.label}</td><td>${c.weight}%</td></tr>`)
    .join('');

  const frameRows = allFrames()
    .map((f) => `<tr><td>${f.name}${f.premium ? ' ⭐' : ''}</td><td>💎 ${f.priceGems}</td><td>${f.description}</td></tr>`)
    .join('');

  const sections: [string, string, string][] = [
    [
      'start',
      '🎴 Getting started',
      `<p>Meliora lives in your Discord server. As people chat, <b>card drops</b> appear automatically
       (every ~15 messages by default) — three cards with grab buttons, first come first served. You can also
       <b>wish</b> (gacha pull) with <code>/pull</code> in Discord or right here on the <a href="/wish">Wish page</a>,
       and buy an instant extra drop with <code>/drop</code>.</p>
       <p>Every copy of a character is unique: it has a short <b>code</b> (like <code>K7M2XA</code>) you use in
       commands, and a <b>version number</b> — the 4th copy of a character ever minted is <b>v4</b>, forever.
       Low versions (v1–v9) are the rarest flex in the game.</p>
       <p>Start with <code>/daily</code> (resets midnight PST), grab drops fast, and check <code>/help</code> in Discord any time.</p>`,
    ],
    [
      'currencies',
      '💰 The three currencies',
      `<table>
        <tr><th>Currency</th><th>Earn it from</th><th>Spend it on</th></tr>
        <tr><td>🎟️ <b>${GAME.ticketName}</b></td><td>/daily (+${GAME.dailyTickets}), battle wins (+${GAME.battleRewardWinTickets}), clan war seasons</td>
            <td>Wishes (${GAME.pullCostTickets}), extra drops (${GAME.dropCostTickets}), founding clans (${GAME.clanCreateCostTickets})</td></tr>
        <tr><td>✨ <b>${GAME.dustName}</b></td><td>Burning cards, battles, /daily (+${GAME.dailyDust})</td>
            <td>Repairs, condition upgrades, dyes, training</td></tr>
        <tr><td>💎 <b>${GAME.gemName}</b></td><td>/daily (+${GAME.dailyGems}), top-3 clan war placements</td>
            <td>Frames and profile banners in /shop</td></tr>
       </table>
       <p>The loop: <b>Tickets acquire</b> cards, <b>Stardust maintains</b> them, <b>Gems beautify</b> them.
       Duplicate cards aren't dead weight — <code>/burn</code> them into Stardust (rarer + better condition = more dust;
       morphs pay ${GAME.burnMorphMult}×).</p>`,
    ],
    [
      'rarities',
      '🏆 Rarities & versions',
      `<p>Five rarity tiers decide how often a character appears and its combat baseline:</p>
       <table><tr><th>Rarity</th><th>Drop rate</th><th>Base power</th></tr>${rarityRows}</table>
       <p>Rarity belongs to the <i>character</i>; the <b>version number</b> belongs to your specific copy.
       Version feeds the <b>Vanity</b> grade: v1–9 = S, v10–99 = A, v100–499 = B, v500–999 = C, v1000+ = F.</p>`,
    ],
    [
      'conditions',
      '⭐ Conditions & upgrading',
      `<p>Every card rolls a <b>condition</b> the moment it's claimed — it never changes on its own:</p>
       <table><tr><th>Condition</th><th>Roll chance</th></tr>${conditionRows}</table>
       <p>Condition drives the <b>Purity</b> grade (Mint = S … Damaged = F). You can raise it one tier at a time
       with <code>/upgrade</code>: ✨ ${Object.entries(GAME.upgradeCost)
         .map(([tier, cost]) => `${cost} to reach ${tier}`)
         .join(', ')}.</p>`,
    ],
    [
      'stats',
      '📊 Stats: the five grades',
      `<p>Cards don't have fixed stats — they're computed from five graded modifiers (S/A/B/C/F), so <i>how</i>
       you got a card matters as much as <i>which</i> card:</p>
       <table>
        <tr><th>Grade</th><th>Determined by</th></tr>
        <tr><td><b>Vanity</b></td><td>Version number — lower is better</td></tr>
        <tr><td><b>Purity</b></td><td>Condition rolled at claim</td></tr>
        <tr><td><b>Swiftness</b></td><td>How fast you clicked the grab button — under 3s = S, over 30s = F (wishes get a neutral B)</td></tr>
        <tr><td><b>Wellness</b></td><td>S when healthy, F when injured (0% durability) — injured cards can't battle</td></tr>
        <tr><td><b>Style</b></td><td>Cosmetics: dye = C, frame = B, frame + dye = A, ⭐ premium frame + dye = S</td></tr>
       </table>
       <p>These combine with the rarity baseline into <b>Power</b>, split into ⚔️ ATK, ❤️ HP, and 💨 SPD.
       A mint v1 UR grabbed in two seconds is a monster; a damaged v1500 common grabbed late is… a pet.</p>`,
    ],
    [
      'battles',
      '⚔️ Battles',
      `<p><code>/battle @user card:CODE</code> challenges someone to a duel. They accept and pick their own card
       via a popup, then the fight simulates automatically: the faster card strikes first, hits vary, crits land at 12%.</p>
       <p>The winner earns 🎟️ ${GAME.battleRewardWinTickets} + ✨ ${GAME.battleRewardWinDust} (loser gets ✨ ${GAME.battleRewardLossDust}),
       and both cards lose durability (winner −${GAME.battleDurabilityLossWin}, loser −${GAME.battleDurabilityLossLoss}).
       There's a ${GAME.battleCooldownMin}-minute cooldown between battles.</p>
       <p><b>Durability</b> is Karuta-style wear: worn cards fight below their peak, and at 0% the card is 🤕
       <b>injured</b> — benched until you <code>/repair</code> it (✨ ${GAME.repairCostPerPoint} per point).</p>`,
    ],
    [
      'training',
      '🎮 Training & levels',
      `<p><code>/train card:CODE</code> levels a card up to <b>Lv${GAME.maxCardLevel}</b> through skill minigames.
       Each attempt costs ✨ ${GAME.trainBaseCostDust} × current level, paid up front — win the game to level up,
       lose and the fee is gone. <b>Both the cost and the difficulty scale with level.</b></p>
       <p>Games include the <b>Memory Trial</b> (memorize an emoji sequence — longer and faster at high levels) and
       <b>Quick Draw</b> (strike within a shrinking reaction window). Different characters can have different
       minigames — Neon Ronin cards, for example, always train with Quick Draw.</p>
       <p>Levels add Power and scale ATK hard: a maxed card hits roughly <b>twice</b> as hard as Lv1.</p>`,
    ],
    [
      'morphs',
      '🌈 Morphs',
      `<p>Every mint has a <b>${Math.round(GAME.morphChance * 100)}% chance</b> to roll a <b>morph</b>: a permanent,
       random recolor of the entire card — a hue shift, sometimes with an <i>abnormality</i>:
       <b>Black &amp; White</b>, <b>Inverted</b>, <b>Sepia</b>, or <b>Vivid</b>.</p>
       <p>The recolor applies to everything — art, badges, even applied frames. Morphs are announced with a 🌈
       callout when pulled or grabbed, marked 🌈 everywhere, and burn for <b>${GAME.burnMorphMult}× dust</b>.
       Collectors keep them; pragmatists cash them in.</p>`,
    ],
    [
      'cosmetics',
      '🖼️ Frames, dyes & Style',
      `<p><b>Frames</b> are 💎-bought items (<code>/shop frames</code>, <code>/frame buy/apply/remove</code>).
       A frame replaces the card's rarity border with its own look, moves freely between your cards, and returns
       to your inventory if the card is traded or burned.</p>
       <table><tr><th>Frame</th><th>Price</th><th></th></tr>${frameRows}</table>
       <p><b>Dyes</b> (✨ ${allDyes()[0]?.priceDust}+, <code>/dye apply</code>) recolor a card's border and are consumed on use.
       Cosmetics feed the <b>Style</b> grade — a ⭐ premium frame plus a dye hits Style S for a real power bonus.</p>`,
    ],
    [
      'profiles',
      '🪪 Profiles & banners',
      `<p><code>/profile</code> renders your profile card: your equipped <b>banner</b>, avatar, currencies, clan,
       and your best card as a showcase. You can see yours on the <a href="/me">Collection page</a> too.</p>
       <p>Banners are 💎 cosmetics (${allBanners()
         .map((b) => b.name)
         .join(', ')}) — buy with <code>/banner buy</code> (auto-equips) and switch any time with <code>/banner equip</code>.</p>`,
    ],
    [
      'clans',
      '🏯 Clans & war seasons',
      `<p>Found a clan for 🎟️ ${GAME.clanCreateCostTickets} (<code>/clan create</code>) or join one
       (<code>/clan join</code>). Every ranked duel earns <b>war points</b> for your clan: +${GAME.clanWarPointsWin}
       for a win, +${GAME.clanWarPointsLoss} for a loss.</p>
       <p>War runs in <b>${GAME.seasonLengthDays}-day seasons</b>. When a season ends, the top clans are recorded in
       history and <b>every member</b> of the top three is paid:
       ${GAME.seasonRewardTickets.map((t, i) => `${['🥇', '🥈', '🥉'][i]} 🎟️ ${t} + 💎 ${GAME.seasonRewardGems[i]}`).join(' · ')}.
       Then all scores reset and the next season begins. Check standings with <code>/clan war</code>.</p>`,
    ],
    [
      'trading',
      '🔄 Trading, wishlist & more',
      `<p><b>Trading:</b> <code>/trade @user give:CODE receive:CODE</code> posts an offer they accept or decline.
       Ownership is re-verified at the moment of acceptance, so stale offers can't be exploited.</p>
       <p><b>Wishlist:</b> track up to ${GAME.wishlistMax} characters with <code>/wishlist add</code> — you get pinged
       whenever one of them drops in a server you share with the bot.</p>
       <p><b>Grab cooldown:</b> you can grab a dropped card every ${Math.round(GAME.grabCooldownSec / 60)} minutes —
       choose wisely, and remember your claim speed is engraved into the card's Swiftness forever.</p>`,
    ],
    [
      'sandbox',
      '🧪 Sandbox (testers)',
      `<p>Admin-flagged testers can enter an isolated test realm with <code>/sandbox on</code>: no cooldowns,
       <code>/sandbox pull100</code> for mass gacha testing, and everything gained is wiped on
       <code>/sandbox off</code> — sandbox progress never touches the real economy (real cards are read-only,
       trades and clans are locked, and test mints don't consume real version numbers).</p>`,
    ],
  ];

  const toc = sections.map(([id, title]) => `<a href="#${id}">${title.replace(/^\S+ /, '')}</a>`).join('');
  const body = sections
    .map(([id, title, html]) => `<h2 id="${id}">${title}</h2>${html}`)
    .join('');

  return `<h1>How to Play</h1>
    <p class="muted">Everything in Meliora, explained — the numbers below are read live from the game's
    actual configuration, so this page is always accurate.</p>
    <div class="toc">${toc}</div>
    ${body}`;
}
