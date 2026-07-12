import { GuildConfig } from '@prisma/client';
import { prisma } from './db';

// Guild configs are read on every message, so cache them per shard with a
// short TTL. Writes go through setGuildConfig which invalidates the cache.
const TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { config: GuildConfig; expiresAt: number }>();

const DEFAULTS = { dropChannelId: null, messagesPerDrop: 15, dropCooldownSec: 120 };

export async function getGuildConfig(guildId: string): Promise<GuildConfig> {
  const cached = cache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.config;

  const config =
    (await prisma.guildConfig.findUnique({ where: { id: guildId } })) ??
    ({ id: guildId, ...DEFAULTS } as GuildConfig);

  cache.set(guildId, { config, expiresAt: Date.now() + TTL_MS });
  return config;
}

export async function setGuildConfig(
  guildId: string,
  data: Partial<Pick<GuildConfig, 'dropChannelId' | 'messagesPerDrop' | 'dropCooldownSec'>>,
): Promise<GuildConfig> {
  const config = await prisma.guildConfig.upsert({
    where: { id: guildId },
    update: data,
    create: { id: guildId, ...data },
  });
  cache.set(guildId, { config, expiresAt: Date.now() + TTL_MS });
  return config;
}
