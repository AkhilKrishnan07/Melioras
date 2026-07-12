// One-off: merge popular anime/manga/manhwa characters into data/characters.json.
// Idempotent — skips slugs that already exist.
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'data', 'characters.json');
const existing = JSON.parse(fs.readFileSync(file, 'utf-8'));

const add = [
  // Naruto
  ['naruto-uzumaki', 'Naruto Uzumaki', 'Naruto', 'ur'],
  ['sasuke-uchiha', 'Sasuke Uchiha', 'Naruto', 'ssr'],
  ['kakashi-hatake', 'Kakashi Hatake', 'Naruto', 'ssr'],
  ['itachi-uchiha', 'Itachi Uchiha', 'Naruto', 'ssr'],
  ['sakura-haruno', 'Sakura Haruno', 'Naruto', 'sr'],
  ['hinata-hyuga', 'Hinata Hyuga', 'Naruto', 'sr'],
  ['gaara', 'Gaara', 'Naruto', 'sr'],
  ['jiraiya', 'Jiraiya', 'Naruto', 'sr'],
  ['rock-lee', 'Rock Lee', 'Naruto', 'r'],
  ['shikamaru-nara', 'Shikamaru Nara', 'Naruto', 'r'],
  ['kiba-inuzuka', 'Kiba Inuzuka', 'Naruto', 'c'],
  ['choji-akimichi', 'Choji Akimichi', 'Naruto', 'c'],
  // One Piece
  ['monkey-d-luffy', 'Monkey D. Luffy', 'One Piece', 'ur'],
  ['roronoa-zoro', 'Roronoa Zoro', 'One Piece', 'ssr'],
  ['portgas-d-ace', 'Portgas D. Ace', 'One Piece', 'ssr'],
  ['trafalgar-law', 'Trafalgar Law', 'One Piece', 'ssr'],
  ['nami', 'Nami', 'One Piece', 'sr'],
  ['sanji', 'Sanji', 'One Piece', 'sr'],
  ['nico-robin', 'Nico Robin', 'One Piece', 'sr'],
  ['boa-hancock', 'Boa Hancock', 'One Piece', 'sr'],
  ['usopp', 'Usopp', 'One Piece', 'r'],
  ['tony-tony-chopper', 'Tony Tony Chopper', 'One Piece', 'r'],
  ['franky', 'Franky', 'One Piece', 'c'],
  ['brook', 'Brook', 'One Piece', 'c'],
  // Dragon Ball
  ['son-goku', 'Son Goku', 'Dragon Ball', 'ur'],
  ['vegeta', 'Vegeta', 'Dragon Ball', 'ssr'],
  ['frieza', 'Frieza', 'Dragon Ball', 'ssr'],
  ['son-gohan', 'Son Gohan', 'Dragon Ball', 'sr'],
  ['piccolo', 'Piccolo', 'Dragon Ball', 'sr'],
  ['trunks', 'Trunks', 'Dragon Ball', 'sr'],
  ['bulma', 'Bulma', 'Dragon Ball', 'r'],
  ['krillin', 'Krillin', 'Dragon Ball', 'r'],
  ['yamcha', 'Yamcha', 'Dragon Ball', 'c'],
  // Bleach
  ['ichigo-kurosaki', 'Ichigo Kurosaki', 'Bleach', 'ur'],
  ['rukia-kuchiki', 'Rukia Kuchiki', 'Bleach', 'sr'],
  ['byakuya-kuchiki', 'Byakuya Kuchiki', 'Bleach', 'sr'],
  ['kenpachi-zaraki', 'Kenpachi Zaraki', 'Bleach', 'sr'],
  ['toshiro-hitsugaya', 'Toshiro Hitsugaya', 'Bleach', 'sr'],
  ['orihime-inoue', 'Orihime Inoue', 'Bleach', 'r'],
  ['renji-abarai', 'Renji Abarai', 'Bleach', 'r'],
  // Attack on Titan
  ['eren-yeager', 'Eren Yeager', 'Attack on Titan', 'ur'],
  ['levi-ackerman', 'Levi Ackerman', 'Attack on Titan', 'ur'],
  ['mikasa-ackerman', 'Mikasa Ackerman', 'Attack on Titan', 'ssr'],
  ['armin-arlert', 'Armin Arlert', 'Attack on Titan', 'sr'],
  ['erwin-smith', 'Erwin Smith', 'Attack on Titan', 'sr'],
  ['annie-leonhart', 'Annie Leonhart', 'Attack on Titan', 'sr'],
  ['historia-reiss', 'Historia Reiss', 'Attack on Titan', 'r'],
  ['jean-kirstein', 'Jean Kirstein', 'Attack on Titan', 'r'],
  ['connie-springer', 'Connie Springer', 'Attack on Titan', 'c'],
  // Demon Slayer
  ['tanjiro-kamado', 'Tanjiro Kamado', 'Demon Slayer', 'ur'],
  ['nezuko-kamado', 'Nezuko Kamado', 'Demon Slayer', 'ssr'],
  ['kyojuro-rengoku', 'Kyojuro Rengoku', 'Demon Slayer', 'ssr'],
  ['muzan-kibutsuji', 'Muzan Kibutsuji', 'Demon Slayer', 'ssr'],
  ['zenitsu-agatsuma', 'Zenitsu Agatsuma', 'Demon Slayer', 'sr'],
  ['inosuke-hashibira', 'Inosuke Hashibira', 'Demon Slayer', 'sr'],
  ['giyu-tomioka', 'Giyu Tomioka', 'Demon Slayer', 'sr'],
  ['shinobu-kocho', 'Shinobu Kocho', 'Demon Slayer', 'sr'],
  ['murata', 'Murata', 'Demon Slayer', 'c'],
  // Jujutsu Kaisen
  ['satoru-gojo', 'Satoru Gojo', 'Jujutsu Kaisen', 'ur'],
  ['yuji-itadori', 'Yuji Itadori', 'Jujutsu Kaisen', 'ssr'],
  ['ryomen-sukuna', 'Ryomen Sukuna', 'Jujutsu Kaisen', 'ssr'],
  ['megumi-fushiguro', 'Megumi Fushiguro', 'Jujutsu Kaisen', 'sr'],
  ['nobara-kugisaki', 'Nobara Kugisaki', 'Jujutsu Kaisen', 'sr'],
  ['maki-zenin', 'Maki Zenin', 'Jujutsu Kaisen', 'sr'],
  ['toge-inumaki', 'Toge Inumaki', 'Jujutsu Kaisen', 'r'],
  ['panda', 'Panda', 'Jujutsu Kaisen', 'r'],
  // My Hero Academia
  ['izuku-midoriya', 'Izuku Midoriya', 'My Hero Academia', 'ur'],
  ['all-might', 'All Might', 'My Hero Academia', 'ssr'],
  ['katsuki-bakugo', 'Katsuki Bakugo', 'My Hero Academia', 'ssr'],
  ['shoto-todoroki', 'Shoto Todoroki', 'My Hero Academia', 'ssr'],
  ['ochaco-uraraka', 'Ochaco Uraraka', 'My Hero Academia', 'sr'],
  ['tenya-iida', 'Tenya Iida', 'My Hero Academia', 'r'],
  ['tsuyu-asui', 'Tsuyu Asui', 'My Hero Academia', 'r'],
  ['minoru-mineta', 'Minoru Mineta', 'My Hero Academia', 'c'],
  // Chainsaw Man
  ['denji', 'Denji', 'Chainsaw Man', 'ur'],
  ['makima', 'Makima', 'Chainsaw Man', 'ssr'],
  ['power', 'Power', 'Chainsaw Man', 'ssr'],
  ['pochita', 'Pochita', 'Chainsaw Man', 'ssr'],
  ['aki-hayakawa', 'Aki Hayakawa', 'Chainsaw Man', 'sr'],
  ['reze', 'Reze', 'Chainsaw Man', 'sr'],
  ['kobeni-higashiyama', 'Kobeni Higashiyama', 'Chainsaw Man', 'r'],
  // Spy x Family
  ['anya-forger', 'Anya Forger', 'Spy x Family', 'ur'],
  ['loid-forger', 'Loid Forger', 'Spy x Family', 'ssr'],
  ['yor-forger', 'Yor Forger', 'Spy x Family', 'ssr'],
  ['bond-forger', 'Bond Forger', 'Spy x Family', 'r'],
  ['franky-franklin', 'Franky Franklin', 'Spy x Family', 'c'],
  // One Punch Man
  ['saitama', 'Saitama', 'One Punch Man', 'ur'],
  ['genos', 'Genos', 'One Punch Man', 'ssr'],
  ['tatsumaki', 'Tatsumaki', 'One Punch Man', 'ssr'],
  ['king', 'King', 'One Punch Man', 'sr'],
  ['fubuki', 'Fubuki', 'One Punch Man', 'sr'],
  ['mumen-rider', 'Mumen Rider', 'One Punch Man', 'r'],
  // Death Note
  ['light-yagami', 'Light Yagami', 'Death Note', 'ur'],
  ['l-lawliet', 'L Lawliet', 'Death Note', 'ur'],
  ['ryuk', 'Ryuk', 'Death Note', 'ssr'],
  ['misa-amane', 'Misa Amane', 'Death Note', 'sr'],
  ['near', 'Near', 'Death Note', 'r'],
  // Fullmetal Alchemist
  ['edward-elric', 'Edward Elric', 'Fullmetal Alchemist', 'ur'],
  ['alphonse-elric', 'Alphonse Elric', 'Fullmetal Alchemist', 'ssr'],
  ['roy-mustang', 'Roy Mustang', 'Fullmetal Alchemist', 'ssr'],
  ['riza-hawkeye', 'Riza Hawkeye', 'Fullmetal Alchemist', 'sr'],
  ['scar', 'Scar', 'Fullmetal Alchemist', 'sr'],
  ['winry-rockbell', 'Winry Rockbell', 'Fullmetal Alchemist', 'r'],
  // Hunter x Hunter
  ['gon-freecss', 'Gon Freecss', 'Hunter x Hunter', 'ur'],
  ['killua-zoldyck', 'Killua Zoldyck', 'Hunter x Hunter', 'ur'],
  ['hisoka', 'Hisoka', 'Hunter x Hunter', 'ssr'],
  ['kurapika', 'Kurapika', 'Hunter x Hunter', 'ssr'],
  ['chrollo-lucilfer', 'Chrollo Lucilfer', 'Hunter x Hunter', 'ssr'],
  ['leorio-paradinight', 'Leorio Paradinight', 'Hunter x Hunter', 'r'],
  ['tonpa', 'Tonpa', 'Hunter x Hunter', 'c'],
  // Tokyo Ghoul
  ['ken-kaneki', 'Ken Kaneki', 'Tokyo Ghoul', 'ur'],
  ['touka-kirishima', 'Touka Kirishima', 'Tokyo Ghoul', 'ssr'],
  ['juzo-suzuya', 'Juzo Suzuya', 'Tokyo Ghoul', 'sr'],
  ['rize-kamishiro', 'Rize Kamishiro', 'Tokyo Ghoul', 'sr'],
  ['hideyoshi-nagachika', 'Hideyoshi Nagachika', 'Tokyo Ghoul', 'r'],
  // Re:Zero
  ['rem', 'Rem', 'Re:Zero', 'ur'],
  ['emilia', 'Emilia', 'Re:Zero', 'ssr'],
  ['ram', 'Ram', 'Re:Zero', 'sr'],
  ['subaru-natsuki', 'Subaru Natsuki', 'Re:Zero', 'sr'],
  ['beatrice', 'Beatrice', 'Re:Zero', 'sr'],
  ['puck', 'Puck', 'Re:Zero', 'r'],
  // Konosuba
  ['megumin', 'Megumin', 'Konosuba', 'ssr'],
  ['aqua', 'Aqua', 'Konosuba', 'ssr'],
  ['darkness', 'Darkness', 'Konosuba', 'sr'],
  ['kazuma-sato', 'Kazuma Sato', 'Konosuba', 'sr'],
  ['chris', 'Chris', 'Konosuba', 'c'],
  // Evangelion
  ['rei-ayanami', 'Rei Ayanami', 'Neon Genesis Evangelion', 'ssr'],
  ['asuka-langley', 'Asuka Langley Soryu', 'Neon Genesis Evangelion', 'ssr'],
  ['shinji-ikari', 'Shinji Ikari', 'Neon Genesis Evangelion', 'ssr'],
  ['misato-katsuragi', 'Misato Katsuragi', 'Neon Genesis Evangelion', 'sr'],
  ['kaworu-nagisa', 'Kaworu Nagisa', 'Neon Genesis Evangelion', 'sr'],
  // JoJo's Bizarre Adventure
  ['jotaro-kujo', 'Jotaro Kujo', "JoJo's Bizarre Adventure", 'ur'],
  ['dio-brando', 'Dio Brando', "JoJo's Bizarre Adventure", 'ur'],
  ['joseph-joestar', 'Joseph Joestar', "JoJo's Bizarre Adventure", 'ssr'],
  ['giorno-giovanna', 'Giorno Giovanna', "JoJo's Bizarre Adventure", 'ssr'],
  ['jolyne-cujoh', 'Jolyne Cujoh', "JoJo's Bizarre Adventure", 'ssr'],
  ['speedwagon', 'Robert E. O. Speedwagon', "JoJo's Bizarre Adventure", 'r'],
  // Frieren
  ['frieren', 'Frieren', 'Frieren: Beyond Journey’s End', 'ur'],
  ['himmel', 'Himmel', 'Frieren: Beyond Journey’s End', 'ssr'],
  ['fern', 'Fern', 'Frieren: Beyond Journey’s End', 'ssr'],
  ['stark', 'Stark', 'Frieren: Beyond Journey’s End', 'sr'],
  ['heiter', 'Heiter', 'Frieren: Beyond Journey’s End', 'r'],
  // Oshi no Ko
  ['ai-hoshino', 'Ai Hoshino', 'Oshi no Ko', 'ur'],
  ['aqua-hoshino', 'Aqua Hoshino', 'Oshi no Ko', 'ssr'],
  ['ruby-hoshino', 'Ruby Hoshino', 'Oshi no Ko', 'sr'],
  ['kana-arima', 'Kana Arima', 'Oshi no Ko', 'sr'],
  ['mem-cho', 'MEM-cho', 'Oshi no Ko', 'r'],
  // Solo Leveling (manhwa)
  ['sung-jinwoo', 'Sung Jinwoo', 'Solo Leveling', 'ur'],
  ['cha-hae-in', 'Cha Hae-In', 'Solo Leveling', 'ssr'],
  ['igris', 'Igris', 'Solo Leveling', 'sr'],
  ['beru', 'Beru', 'Solo Leveling', 'sr'],
  ['go-gunhee', 'Go Gunhee', 'Solo Leveling', 'sr'],
  ['yoo-jinho', 'Yoo Jinho', 'Solo Leveling', 'r'],
  // Tower of God (manhwa)
  ['twenty-fifth-bam', 'Twenty-Fifth Bam', 'Tower of God', 'ur'],
  ['khun-aguero-agnis', 'Khun Aguero Agnis', 'Tower of God', 'ssr'],
  ['rak-wraithraiser', 'Rak Wraithraiser', 'Tower of God', 'sr'],
  ['rachel', 'Rachel', 'Tower of God', 'r'],
  ['shibisu', 'Shibisu', 'Tower of God', 'c'],
  // The God of High School (manhwa)
  ['jin-mori', 'Jin Mori', 'The God of High School', 'ur'],
  ['han-daewi', 'Han Daewi', 'The God of High School', 'sr'],
  ['yoo-mira', 'Yoo Mira', 'The God of High School', 'sr'],
  // Omniscient Reader's Viewpoint (manhwa)
  ['kim-dokja', 'Kim Dokja', "Omniscient Reader's Viewpoint", 'ur'],
  ['yoo-joonghyuk', 'Yoo Joonghyuk', "Omniscient Reader's Viewpoint", 'ssr'],
  ['han-sooyoung', 'Han Sooyoung', "Omniscient Reader's Viewpoint", 'sr'],
  // Berserk
  ['guts', 'Guts', 'Berserk', 'ur'],
  ['griffith', 'Griffith', 'Berserk', 'ssr'],
  ['casca', 'Casca', 'Berserk', 'sr'],
  ['puck-berserk', 'Puck', 'Berserk', 'c'],
  // Vinland Saga
  ['thorfinn', 'Thorfinn', 'Vinland Saga', 'ssr'],
  ['askeladd', 'Askeladd', 'Vinland Saga', 'ssr'],
  ['canute', 'Canute', 'Vinland Saga', 'sr'],
  ['einar', 'Einar', 'Vinland Saga', 'r'],
  // Mob Psycho 100
  ['shigeo-kageyama', 'Shigeo Kageyama', 'Mob Psycho 100', 'ur'],
  ['reigen-arataka', 'Reigen Arataka', 'Mob Psycho 100', 'ssr'],
  ['dimple', 'Dimple', 'Mob Psycho 100', 'r'],
  // Haikyuu!!
  ['shoyo-hinata', 'Shoyo Hinata', 'Haikyuu!!', 'ssr'],
  ['tobio-kageyama', 'Tobio Kageyama', 'Haikyuu!!', 'ssr'],
  ['kei-tsukishima', 'Kei Tsukishima', 'Haikyuu!!', 'sr'],
  ['yu-nishinoya', 'Yu Nishinoya', 'Haikyuu!!', 'r'],
  ['tadashi-yamaguchi', 'Tadashi Yamaguchi', 'Haikyuu!!', 'c'],
  // Blue Lock
  ['yoichi-isagi', 'Yoichi Isagi', 'Blue Lock', 'ssr'],
  ['rin-itoshi', 'Rin Itoshi', 'Blue Lock', 'ssr'],
  ['seishiro-nagi', 'Seishiro Nagi', 'Blue Lock', 'sr'],
  ['meguru-bachira', 'Meguru Bachira', 'Blue Lock', 'sr'],
  ['hyoma-chigiri', 'Hyoma Chigiri', 'Blue Lock', 'r'],
  // Sword Art Online
  ['kirito', 'Kirito', 'Sword Art Online', 'ssr'],
  ['asuna', 'Asuna', 'Sword Art Online', 'ssr'],
  ['sinon', 'Sinon', 'Sword Art Online', 'sr'],
  ['leafa', 'Leafa', 'Sword Art Online', 'r'],
  ['klein', 'Klein', 'Sword Art Online', 'c'],
];

const have = new Set(existing.map((c) => c.slug));
let added = 0;
for (const [slug, name, series, rarity] of add) {
  if (have.has(slug)) continue;
  existing.push({ slug, name, series, rarity });
  have.add(slug);
  added++;
}

fs.writeFileSync(file, JSON.stringify(existing, null, 2) + '\n');
const byRarity = {};
for (const c of existing) byRarity[c.rarity] = (byRarity[c.rarity] || 0) + 1;
console.log(`Added ${added}; total ${existing.length} characters.`, JSON.stringify(byRarity));
