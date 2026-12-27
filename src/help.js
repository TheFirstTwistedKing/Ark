import { SlashCommandBuilder as Slash } from 'discord.js';
import { EPHEMERAL, embed } from './lib/util.js';

const 도움말 = {
  data: new Slash().setName('도움말').setDescription('봇 사용법을 봅니다'),
  execute: (i) => i.reply({
    flags: EPHEMERAL,
    embeds: [embed('사용법', '처음이라면 `/캐릭터 생성`부터 시작하세요.').addFields(
      { name: '롤플레이', value: '`/캐릭터` `/연기` `/이동` `/사냥` `/결투` `/장착` `/백과`' },
      { name: '경제 (LEVC)', value: '`/지갑` `/출석` `/직업` `/일하기` `/의뢰` `/송금` `/부자순위`' },
      { name: '상점과 투자', value: '`/상점` `/가방` `/사용` `/주식` `/가게`' },
      { name: '은신처', value: '`/은신처 마련` `/은신처 보기` `/은신처 꾸미기` `/은신처 건설` `/은신처 휴식`' },
      { name: '음악', value: '`/노래 재생` `/노래 파일` `/노래 대기열`' },
      { name: '대회', value: '`/대회` `/투표` `/점수`' },
      { name: '운영진', value: '`/설정` `/보안` `/경고` `/타임아웃` `/추방` `/차단` `/차단해제` `/청소` `/채널잠금` `/세계관` `/경제관리`' },
    )],
  }),
};
export const commands = [도움말];
