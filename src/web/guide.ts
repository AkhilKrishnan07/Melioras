// The in-depth "How to Play" guide. Numbers are interpolated from the live
// game constants, so the tutorial always matches the actual configuration.
import { GAME } from '../lib/constants';
import { CONDITIONS } from '../lib/condition';
import { allBanners, allFrames } from '../lib/cosmetics';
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
       <b>wish</b> with <code>/pull</code> in Discord or right here on the <a href="/wish">Wish page</a> — a wish
       rolls <b>3 cards and you pick one</b>, and the faster you pick, the higher its Swiftness (under 0.5s = S).
       You can also buy an instant extra drop with <code>/drop</code>.</p>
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
            <td>Repairs, condition upgrades, training</td></tr>
        <tr><td>💎 <b>${GAME.gemName}</b></td><td>/daily (+${GAME.dailyGems}), top-3 clan war placements</td>
            <td>Frames, banners, and dye rolls in /shop</td></tr>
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
       <p>A character can exist at <b>several rarities at once</b> — each rarity is its own card, with its own
       art and its own independent version numbers. The <b>version number</b> belongs to your specific copy and
       feeds the <b>Vanity</b> grade: v1–9 = S, v10–99 = A, v100–499 = B, v500–999 = C, v1000+ = F.</p>
       <p>Every character card links back to its <b>source</b> — the character's bio and its series page on
       MyAnimeList / AniList — shown on <code>/view</code>, <code>/cardinfo</code>, <code>/lookup</code>, and the
       card &amp; character pages here on the site.</p>`,
    ],
    [
      'conditions',
      '⭐ Conditions & upgrading',
      `<p>Every card rolls a <b>condition</b> the moment it's claimed — it never changes on its own:</p>
       <table><tr><th>Condition</th><th>Roll chance</th></tr>${conditionRows}</table>
       <p>Condition drives the <b>Purity</b> grade (Mint = S … Damaged = F). You can raise it one tier at a time
       with <code>/upgrade</code> (or the ✨ Upgrade button on the card's <a href="/me">web page</a>): ✨ ${Object.entries(GAME.upgradeCost)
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
        <tr><td><b>Swiftness</b></td><td>How fast you claimed the card — grabbing a drop <i>or</i> picking a wish. Under 0.5s = S, then &lt;2s = A, &lt;5s = B, &lt;15s = C, else F</td></tr>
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
       <p>Prefer the browser? The <a href="/battle">Battle page</a> does the same thing asynchronously — challenge
       anyone by Discord ID, they accept whenever they're free (no need to both be online), and the challenge
       expires after ${GAME.battleChallengeExpireMinutes} minutes unanswered if nobody responds. Same engine, same
       rewards, same durability cost either way.</p>
       <p>The winner earns 🎟️ ${GAME.battleRewardWinTickets} + ✨ ${GAME.battleRewardWinDust} (loser gets ✨ ${GAME.battleRewardLossDust}),
       and both cards lose durability (winner −${GAME.battleDurabilityLossWin}, loser −${GAME.battleDurabilityLossLoss}).
       There's a ${GAME.battleCooldownMin}-minute cooldown between battles.</p>
       <p><b>Durability</b> is Karuta-style wear: worn cards fight below their peak, and at 0% the card is 🤕
       <b>injured</b> — benched until you <code>/repair</code> it (✨ ${GAME.repairCostPerPoint} per point).</p>`,
    ],
    [
      'ranked',
      '🏟️ Ranked matchmaking',
      `<p><code>/ranked join card:CODE</code> (or the <a href="/ranked">Ranked page</a>) plays a ranked match
       <b>instantly</b> — no waiting for a live opponent. The moment you queue, you're matched against a
       <b>snapshot</b> of a similar-rank player who has also queued this season, and the battle resolves right
       away. The first time you queue each season you're added to that season's <b>pool</b>, so from then on you
       can be someone else's opponent too. No durability wear: ranked stakes are your rating, not repair bills.
       A win pays 🎟️ ${GAME.rankedWinTickets}.</p>
       <p>Only <i>your</i> rating changes when you play — the snapshot you fought is frozen (their rating moves
       when <i>they</i> play). Under the hood a <b>hidden MMR</b> (Elo-style) tracks how good we think you are;
       new players are <i>calibrating</i> for their first ${GAME.rankedProvisionalMatches} matches and move
       between tiers faster.</p>
       <p>Your visible tier is <b>relative to everyone else</b> and <b>self-adjusting</b>: the cutoffs are
       re-learned from the whole season's ratings so the distribution stays roughly
       <b>👑 Master top 1% · 💎 Diamond top 10% · 🔷 Platinum top 20% · 🟡 Gold top 50% · ⚪ Silver top 70% ·
       🟤 Bronze top 90%</b>, with the bottom ~10% <b>🔘 Unranked</b>. So climbing a tier means genuinely
       passing other players, not just hitting a fixed number. The matchmaker also self-tunes its search width
       and rating volatility (K-factor) from how one-sided recent matches have been. See your tier with
       <code>/rank</code>.</p>
       <p><b>Seasons:</b> the ladder runs in seasons with rewards paid automatically at the end — everyone who
       played enough matches gets a reward for their final <b>tier</b>, and top ladder placements earn stacking
       bonuses (see the current season's payout table on the <a href="/ranked">Ranked page</a>). Between seasons
       ratings soften back toward the middle, records reset, and the pool starts fresh, so every season is a new
       climb. <code>/ranked history</code> (or the <a href="/ranked">web ladder</a>) shows anyone's recent matches.</p>`,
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
      `<p><b>Frames</b> are 💎-bought items (<code>/shop frames</code>, <code>/frame buy/apply/remove</code>, or the
       <a href="/cosmetics">Cosmetics page</a>).
       A frame replaces the card's rarity border with its own look, moves freely between your cards, and returns
       to your inventory if the card is traded or burned.</p>
       <table><tr><th>Frame</th><th>Price</th><th></th></tr>${frameRows}</table>
       <p><b>Dyes</b> are Karuta-style: you don't pick a color, you <b>roll a random one</b> with
       <code>/dye buy</code> (💎 ${GAME.dyeCostGems} ${GAME.gemName} each). Every dye is unique — a random color and
       pattern (solid, gradient, stripes, speckle, glow, or dual) — and there's a <b>1-in-100</b> chance of a
       ✦ <b>mystic</b> dye, a rare holographic one-of-a-kind. Roll them, then <code>/dye apply</code> to paint a card
       (and <code>/dye inventory</code> to see your unused ones). A dye travels with its card when traded.</p>
       <p>Cosmetics feed the <b>Style</b> grade — a ⭐ premium frame plus a dye hits Style S for a real power bonus.</p>`,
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
       (<code>/clan join</code>) — in Discord or on the <a href="/clan">Clans page</a>. Every <code>/battle</code> duel earns <b>war points</b> for your clan: +${GAME.clanWarPointsWin}
       for a win, +${GAME.clanWarPointsLoss} for a loss. (Ranked matches don't count — those stake your rating instead.)</p>
       <p>War runs in <b>${GAME.seasonLengthDays}-day seasons</b>. When a season ends, the top clans are recorded in
       history and <b>every member</b> of the top three is paid:
       ${GAME.seasonRewardTickets.map((t, i) => `${['🥇', '🥈', '🥉'][i]} 🎟️ ${t} + 💎 ${GAME.seasonRewardGems[i]}`).join(' · ')}.
       Then all scores reset and the next season begins. Check standings with <code>/clan war</code>.</p>`,
    ],
    [
      'trading',
      '🔄 Flexible trading',
      `<p><code>/trade with:@user</code> (or the <a href="/trade">Trade page</a> on the web) opens an interactive
       offer you both build together. Each side can add <b>any number</b> of cards, ${GAME.ticketName},
       ${GAME.dustName}, ${GAME.gemName}, unapplied frames, and banners — mix and match freely. (Dyes travel with
       whatever card they're already on; they can't be offered loose.)</p>
       <p><b>Two-step confirmation, so nobody accepts by accident:</b></p>
       <table>
        <tr><th>Step</th><th>What it does</th></tr>
        <tr><td>🔒 <b>Lock</b></td><td>Freezes your side of the offer. You can unlock any time to keep editing.</td></tr>
        <tr><td>✅ <b>Approve</b></td><td>The final go-ahead — and it stays <i>disabled until both sides have locked</i>, so you can't approve while still building. Both must approve for the trade to happen.</td></tr>
       </table>
       <p>Any edit to a locked deal clears both approvals, so there's no bait-and-switch. When both approve, the
       whole exchange runs as <b>one atomic swap</b> — every card, coin, frame, and banner is re-checked as still
       available at that exact moment, so a stale offer can never go through half-completed.</p>
       <p><b>Wishlist:</b> track up to ${GAME.wishlistMax} characters with <code>/wishlist add</code> — you get pinged
       whenever one of them drops in a server you share with the bot.</p>
       <p><b>Grab cooldown:</b> you can grab a dropped card every ${Math.round(GAME.grabCooldownSec / 60)} minutes —
       choose wisely, and remember your claim speed is engraved into the card's Swiftness forever.</p>`,
    ],
    [
      'market',
      '🏪 Marketplace',
      `<p>Where <code>/trade</code> is a direct, negotiated swap, the <b>marketplace</b> is the async half:
       list a card for a fixed price and walk away — anyone can buy it whenever.</p>
       <ul>
        <li><b>Sell</b> — <code>/market sell card:CODE price:N [currency]</code>, or the "Sell this card" panel on any
            card's <a href="/me">web page</a>. List for ${GAME.ticketName} or ${GAME.dustName}, up to
            ${GAME.marketMaxListingsPerUser} active listings at once.</li>
        <li><b>Browse</b> — <code>/market browse [rarity] [currency] [max]</code>, or the
            <a href="/market">Marketplace page</a>.</li>
        <li><b>Buy &amp; cancel</b> — <code>/market buy id:&lt;id&gt;</code> / <code>/market cancel</code> /
            <code>/market mine</code>, or the 🛒 Buy and ❌ Cancel buttons right on the <a href="/market">website</a>.</li>
       </ul>
       <p>Buying is <b>one atomic transaction</b>: your currency out, the seller's in, and the card is yours — the
       seller's ownership is re-checked at that instant, so a listing can never sell a card twice. A small
       <b>${Math.round(GAME.marketFeePct * 100)}% fee</b> is burned from every sale to keep the economy from
       inflating. While a card is listed it can't be traded, burned, battled, or queued for ranked until you
       cancel — an applied frame comes back to you on sale, while an applied dye travels with the card.</p>`,
    ],
    [
      'history',
      '📜 Card history',
      `<p>Every card carries its <b>full life story</b> — who minted it, how (pulled, grabbed, or gifted), its exact
       claim speed, and every trade it's ever been part of. It's an insert-only log, so provenance can't be faked.</p>
       <p>See it two ways: <code>/cardinfo code:XXXXXX</code> in Discord for the k!ci-style summary, or click any card
       on the <a href="/me">website</a> for the full ownership &amp; trade timeline with usernames and dates. Great for
       verifying a low-version card really is what a trader claims before you deal.</p>
       <p>Zoom out to the whole character with <code>/lookup character:Name</code> (or a character page on the site):
       how many have been minted, how many <b>burnt</b>, how many are still in <b>circulation</b>, how many people
       <b>wishlist</b> it, the card art for each rarity, and the <b>owner of every version</b>.</p>`,
    ],
    [
      'website',
      '🌐 Play on the web',
      `<p>Almost everything the bot does works right here in the browser too — same account, same cards, same
       database, instantly in sync. The only things that stay Discord-only are the ones that <i>need</i> a live
       channel: automatic activity drops, bought <code>/drop</code>s, and <code>/train</code> minigames.
       Everything else:</p>
       <p>• <a href="/me">Your collection</a> — every card, frames, banners, dyes, wishlist, wallet, and rendered profile card, all filterable.<br>
       • <a href="/wish">Wish</a> — gacha pulls, and <b>claim your <code>/daily</code></b>, straight from the browser.<br>
       • Any <a href="/me">card page</a> — <b>sell it</b> on the market, <b>repair</b>, <b>upgrade</b>, <b>burn</b>, apply/remove <b>frames &amp; dyes</b>, plus full stats, grades, and history.<br>
       • <a href="/market">Marketplace</a> — browse, <b>buy</b>, and <b>cancel</b> your own listings.<br>
       • <a href="/cosmetics">Cosmetics</a> — <b>buy frames &amp; banners</b> and <b>roll dyes</b>; equip banners from your collection.<br>
       • <a href="/clan">Clans</a> — found, join, or leave a clan, and see live war-season standings.<br>
       • <a href="/battle">Battle</a> — challenge anyone <b>asynchronously</b>: send a challenge, they accept whenever they're free.<br>
       • <a href="/trade">Trade</a> — open a full offer with another player, build both sides, lock, and approve.<br>
       • <a href="/ranked">Ranked</a> — join the queue and watch matches; <a href="/leaderboard">Leaderboard</a> — top collectors and richest players.</p>
       <p>Sign in with Discord to get started — access is your Discord account, nothing else to set up.</p>`,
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
