// Production entry point: spawns one process per shard.
//
// Discord requires sharding at 2,500 guilds, but this works at any size —
// 'auto' asks Discord how many shards are needed (1 for small bots).
// Run the compiled output: `npm run build && npm start`.
import { ShardingManager } from 'discord.js';
import * as path from 'path';
import { config } from './config';

const manager = new ShardingManager(path.join(__dirname, 'bot.js'), {
  token: config.token,
  totalShards: 'auto',
});

manager.on('shardCreate', (shard) => {
  console.log(`Launching shard ${shard.id}…`);
});

void manager.spawn();
