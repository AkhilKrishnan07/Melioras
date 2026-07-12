// Registers slash commands with Discord. Run once after adding or changing
// commands: `npm run deploy`.
//
// With DEV_GUILD_ID set, commands register instantly in that one server.
// Without it, they register globally (Discord may take up to an hour).
import { REST, Routes } from 'discord.js';
import { commandList } from './commands';
import { config } from './config';

async function main() {
  const body = commandList.map((cmd) => cmd.data.toJSON());
  const rest = new REST().setToken(config.token);

  if (config.devGuildId) {
    await rest.put(Routes.applicationGuildCommands(config.clientId, config.devGuildId), { body });
    console.log(`Registered ${body.length} commands in dev guild ${config.devGuildId} (instant).`);
  } else {
    await rest.put(Routes.applicationCommands(config.clientId), { body });
    console.log(`Registered ${body.length} global commands (may take up to 1 hour to appear).`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
