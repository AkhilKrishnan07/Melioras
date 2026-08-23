// Shard entry point. `npm run dev` runs this directly (single process);
// production runs src/index.ts which spawns one of these per shard.
import {
  ActivityType,
  Client,
  Events,
  GatewayIntentBits,
  Interaction,
  MessageFlags,
} from 'discord.js';
import { commands } from './commands';
import { handleLookupButton, handleLookupSelect } from './commands/lookup';
import { handleMarketButton } from './commands/market';
import { config } from './config';
import { handleBattleButton, handleBattleModal } from './lib/battle';
import { handleBurnButton } from './lib/burn';
import { handleCollectionButton, handleCollectionModal, handleCollectionSelect } from './lib/collectionView';
import { handleDyeInventoryButton, handleDyeInventorySelect } from './lib/dyeInventoryView';
import { handleImportBatchModal, handleImportButton, handleImportModal, handleImportSelect } from './lib/importFlow';
import { handleInventoryButton, handleInventorySelect } from './lib/inventoryView';
import { handleWishlistButton, handleWishlistSelect } from './lib/wishlistView';
import { syncAppEmojis } from './lib/emojis';
import { handleWishPick, runWish } from './lib/gacha';
import { handleTrainingButton } from './lib/minigames';
import { handleActivity, handleGrab } from './lib/drops';
import { runDyeBuy } from './lib/dyeShop';
import { buildSimPage, buildSimSummary } from './lib/dyeSim';
import { isSandbox } from './lib/sandbox';
import { bindRankedClient } from './lib/matchmaking';
import { refreshRankThresholds } from './lib/rank';
import { startBackupScheduler } from './lib/backup';
import { startRankedSeasonTicker } from './lib/rankedSeason';
import { bindReleaseClient, startReleaseTicker } from './lib/releaseQueue';
import { startSeasonTicker } from './lib/seasons';
import { isBanned } from './lib/settings';
import { handleTradeButton, handleTradeModal } from './lib/tradeSession';
import { startWebServer } from './web/server';

const client = new Client({
  // Deliberately minimal: Guilds + GuildMessages lets us count activity for
  // drops WITHOUT the privileged MessageContent intent, which keeps bot
  // verification at 100+ servers painless.
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
});

client.once(Events.ClientReady, (readyClient) => {
  console.log(
    `[shard ${readyClient.shard?.ids.join(',') ?? '0'}] Logged in as ${readyClient.user.tag} — ${readyClient.guilds.cache.size} guild(s)`,
  );
  readyClient.user.setActivity({ name: '/help · collecting cards', type: ActivityType.Playing });

  void syncAppEmojis(readyClient);

  // Any shard can resolve a ranked match (they're instant), so every shard
  // needs a client handle for announcements and a warm tier-threshold cache.
  bindRankedClient(readyClient);
  void refreshRankThresholds().catch((err) => console.error('Threshold load error:', err));

  // Exactly one process should run scheduled jobs and host the website;
  // shard 0 is the natural home.
  if ((readyClient.shard?.ids ?? [0]).includes(0)) {
    startSeasonTicker();
    startRankedSeasonTicker();
    startBackupScheduler();
    bindReleaseClient(readyClient); // release announcements come from shard 0
    startReleaseTicker();
    startWebServer(readyClient);
  }
});

client.on(Events.MessageCreate, (message) => {
  void handleActivity(message).catch((err) => console.error('messageCreate error:', err));
});

client.on(Events.InteractionCreate, (interaction) => {
  void routeInteraction(interaction).catch(async (err) => {
    console.error('interaction error:', err);
    if (interaction.isRepliable()) {
      const payload = { content: 'Something went wrong — please try again.', flags: MessageFlags.Ephemeral } as const;
      try {
        if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
        else await interaction.reply(payload);
      } catch {
        // interaction already expired; nothing to do
      }
    }
  });
});

async function routeInteraction(interaction: Interaction): Promise<void> {
  // Banned users get nothing — commands, buttons, or autocomplete.
  if (await isBanned(interaction.user.id)) {
    if (interaction.isAutocomplete()) {
      await interaction.respond([]);
    } else if (interaction.isRepliable()) {
      await interaction.reply({ content: '🚫 You are banned from using this bot.', flags: MessageFlags.Ephemeral });
    }
    return;
  }

  if (interaction.isChatInputCommand()) {
    const command = commands.get(interaction.commandName);
    if (!command) {
      await interaction.reply({ content: 'Unknown command.', flags: MessageFlags.Ephemeral });
      return;
    }
    await command.execute(interaction);
    return;
  }

  if (interaction.isAutocomplete()) {
    const command = commands.get(interaction.commandName);
    if (command?.autocomplete) await command.autocomplete(interaction);
    return;
  }

  if (interaction.isButton()) {
    // customId namespaces: grab:<dropId>:<slot> | trd:<action>:<sessionId> | col:<userId>:<page>:<enc> | dyi:<userId>:<page>:<enc> | bt:<a|d>:…
    const [ns, ...parts] = interaction.customId.split(':');
    if (ns === 'grab') {
      await handleGrab(interaction, parts[0], Number.parseInt(parts[1], 10));
    } else if (ns === 'trd') {
      await handleTradeButton(interaction, parts);
    } else if (ns === 'col') {
      await handleCollectionButton(interaction, parts);
    } else if (ns === 'bt') {
      await handleBattleButton(interaction, parts);
    } else if (ns === 'brn') {
      await handleBurnButton(interaction, parts);
    } else if (ns === 'tg') {
      await handleTrainingButton(interaction, parts);
    } else if (ns === 'dyi') {
      await handleDyeInventoryButton(interaction, parts);
    } else if (ns === 'wl') {
      await handleWishlistButton(interaction, parts);
    } else if (ns === 'inv') {
      await handleInventoryButton(interaction, parts);
    } else if (ns === 'mk') {
      await handleMarketButton(interaction, parts);
    } else if (ns === 'imp') {
      await handleImportButton(interaction, parts);
    } else if (ns === 'lk') {
      await handleLookupButton(interaction, parts);
    } else if (ns === 'wp') {
      // Wish pick — claim one of the three candidate cards
      await handleWishPick(interaction, parts);
    } else if (ns === 'pl') {
      // "Wish again" — starts a fresh 3-card wish for whoever clicked, on their wallet
      await interaction.deferReply();
      const result = await runWish(interaction.user.id);
      if (result.ok) {
        await interaction.editReply({ embeds: result.embeds, files: result.files, components: result.components });
      } else {
        await interaction.editReply(result.message);
      }
    } else if (ns === 'dye') {
      // "Buy another" dye — rolls for whoever clicked, on THEIR gem wallet
      await interaction.deferReply();
      const result = await runDyeBuy(interaction.user.id);
      if (result.ok) {
        await interaction.editReply({ embeds: result.embeds, files: result.files, components: result.components });
      } else {
        await interaction.editReply(result.message);
      }
    } else if (ns === 'dsim') {
      // Dye simulator: dsim:new | dsim:<seed>:s | dsim:<seed>:<page>.
      // Only starting a NEW simulation re-checks the sandbox gate; browsing an
      // existing batch is free, pure, and stateless (seed regenerates it all).
      if (parts[0] === 'new') {
        if (!(await isSandbox(interaction.user.id))) {
          await interaction.reply({
            content: '🧪 The dye simulator is sandbox-only — enter with `/sandbox on` first, then try again.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await interaction.deferUpdate();
        const summary = buildSimSummary(Math.floor(Math.random() * 0xffffffff));
        await interaction.editReply({ embeds: summary.embeds, components: summary.components, files: [], attachments: [] });
      } else {
        const seed = Number.parseInt(parts[0], 10);
        await interaction.deferUpdate();
        if (parts[1] === 's') {
          const summary = buildSimSummary(seed);
          await interaction.editReply({ embeds: summary.embeds, components: summary.components, files: [], attachments: [] });
        } else {
          const page = await buildSimPage(seed, Number.parseInt(parts[1], 10));
          await interaction.editReply({ embeds: page.embeds, files: page.files, components: page.components, attachments: [] });
        }
      }
    }
    return;
  }

  if (interaction.isStringSelectMenu()) {
    // Select menus reuse the same customId namespacing as buttons
    const [ns, ...parts] = interaction.customId.split(':');
    if (ns === 'col') {
      await handleCollectionSelect(interaction, parts);
    } else if (ns === 'dyi') {
      await handleDyeInventorySelect(interaction, parts);
    } else if (ns === 'wl') {
      await handleWishlistSelect(interaction, parts);
    } else if (ns === 'inv') {
      await handleInventorySelect(interaction, parts);
    } else if (ns === 'imp') {
      await handleImportSelect(interaction, parts);
    } else if (ns === 'lk') {
      await handleLookupSelect(interaction, parts);
    }
    return;
  }

  if (interaction.isModalSubmit() && interaction.customId.startsWith('btm:')) {
    await handleBattleModal(interaction);
  } else if (interaction.isModalSubmit() && interaction.customId.startsWith('trdm:')) {
    await handleTradeModal(interaction);
  } else if (interaction.isModalSubmit() && interaction.customId.startsWith('colm:')) {
    await handleCollectionModal(interaction);
  } else if (interaction.isModalSubmit() && interaction.customId.startsWith('impm:')) {
    await handleImportModal(interaction);
  } else if (interaction.isModalSubmit() && interaction.customId.startsWith('impb:')) {
    await handleImportBatchModal(interaction);
  }
}

process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));

void client.login(config.token);
