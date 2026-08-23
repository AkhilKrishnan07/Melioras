import { banner } from './banner';
import { battle } from './battle';
import { burn } from './burn';
import { cardinfo } from './cardinfo';
import { clan } from './clan';
import { collection } from './collection';
import { daily } from './daily';
import { drop } from './drop';
import { dye } from './dye';
import { frame } from './frame';
import { help } from './help';
import { importCmd } from './import';
import { inventory } from './inventory';
import { leaderboard } from './leaderboard';
import { lookup } from './lookup';
import { market } from './market';
import { profile } from './profile';
import { pull } from './pull';
import { rank } from './rank';
import { ranked } from './ranked';
import { release } from './release';
import { repair } from './repair';
import { sandbox } from './sandbox';
import { setup } from './setup';
import { shop } from './shop';
import { trade } from './trade';
import { train } from './train';
import type { Command } from './types';
import { upgrade } from './upgrade';
import { view } from './view';
import { wishlist } from './wishlist';

export const commandList: Command[] = [
  banner,
  battle,
  burn,
  cardinfo,
  clan,
  collection,
  daily,
  drop,
  dye,
  frame,
  help,
  importCmd,
  inventory,
  leaderboard,
  lookup,
  market,
  profile,
  pull,
  rank,
  ranked,
  release,
  repair,
  sandbox,
  setup,
  shop,
  trade,
  train,
  upgrade,
  view,
  wishlist,
];

export const commands = new Map<string, Command>(commandList.map((cmd) => [cmd.data.name, cmd]));
