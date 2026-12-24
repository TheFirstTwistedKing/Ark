import { Client, Events, GatewayIntentBits as G, Options } from 'discord.js';
import './config.js';
import { db } from './db.js';
import { commandJson, dispatch } from './dispatch.js';
import { players, register as registerMusic } from './music/player.js';
import { register as registerGuard } from './security/guard.js';
import { register as registerContest } from './contest/commands.js';

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error('DISCORD_TOKEN이 없습니다. .env.example을 .env로 복사하고 봇 토큰을 넣어 주세요.');
  process.exit(1);
}

const client = new Client({
  intents: [G.Guilds, G.GuildMembers, G.GuildModeration, G.GuildMessages, G.MessageContent, G.GuildVoiceStates],
  makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 50 }),
  allowedMentions: { parse: ['users'] }, // @everyone과 역할 멘션은 항상 막는다
});

registerGuard(client);
registerMusic(client);
registerContest(client);
client.on(Events.InteractionCreate, dispatch);
client.on(Events.Error, (error) => console.error('[클라이언트]', error));
client.once(Events.ClientReady, async (c) => {
  console.log(`${c.user.tag} 로그인, 서버 ${c.guilds.cache.size}개`);
  try {
    const list = await c.application.commands.set(commandJson());
    console.log(`명령어 ${list.size}개 등록`);
  } catch (error) { console.error('명령어 등록 실패', error); }
});
process.on('unhandledRejection', (error) => console.error('[미처리 오류]', error));

async function shutdown() {
  for (const p of players.values()) p.destroy();
  await client.destroy();
  db.close();
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

client.login(token).catch((error) => {
  const hint = /disallowed intents/i.test(error.message)
    ? '개발자 포털 > Bot에서 Server Members Intent와 Message Content Intent를 켜 주세요.'
    : error.code === 'TokenInvalid' ? '봇 토큰이 올바르지 않습니다.' : error.message;
  console.error(`로그인 실패: ${hint}`);
  process.exit(1);
});
