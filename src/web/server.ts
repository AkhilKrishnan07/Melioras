// The website: player pages at / (home, guide, collection, wishing) and the
// admin panel at /admin — one Express server, one port, one shared Discord
// OAuth flow. Runs inside the shard-0 bot process.
import { Client } from 'discord.js';
import express from 'express';
import { panelConfig, panelEnabled } from '../config';
import { adminRouter } from '../panel/server';
import { authRouter } from './auth';
import { playerRouter } from './player';

export function startWebServer(client: Client<true>): void {
  if (!panelEnabled) {
    console.log('Website disabled — set DISCORD_CLIENT_SECRET in .env to enable it.');
    return;
  }

  const app = express();
  // 12mb so the admin importer can carry a base64-encoded uploaded portrait in
  // a normal urlencoded form field (avoids adding a multipart dependency).
  app.use(express.urlencoded({ extended: false, limit: '12mb' }));
  app.use(authRouter());
  app.use('/admin', adminRouter());
  app.use(playerRouter(client));

  app.listen(panelConfig.port, panelConfig.host, () => {
    console.log(`Website: ${panelConfig.publicUrl}  (admin panel: ${panelConfig.publicUrl}/admin)`);
  });
}
