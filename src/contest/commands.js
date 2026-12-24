import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder as Slash,
} from 'discord.js';
import { MAX_AMOUNT } from '../config.js';
import { settings } from '../settings.js';
import { bracketCard } from '../lib/cards.js';
import { COLOR, PERM, UserError, embed, escapeMd, money, need, stamp, suggest } from '../lib/util.js';
import * as svc from './service.js';

function needHost(i) {
  const role = settings(i.guildId).contestRole;
  if (!(role && i.member.roles.cache.has(role))) need(i, PERM.ManageEvents, '이벤트 관리하기');
}
const row = (...buttons) => new ActionRowBuilder().addComponents(buttons);
const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

// ── 대회
function lobby(c, closed = false) {
  const list = svc.entrants(c.id);
  const names = list.map((e, n) => `${n + 1}. ${escapeMd(e.name)}`).join('\n');
  return {
    embeds: [embed(c.name, `${c.prize ? `우승 상금 **${money(c.prize)}**\n` : ''}참가자 ${list.length} / ${c.max}\n\n${names || '첫 참가자를 기다립니다.'}`)],
    components: closed ? [] : [row(button(`cup:join:${c.id}`, '참가', ButtonStyle.Primary), button(`cup:leave:${c.id}`, '참가 취소'))],
    allowedMentions: { parse: [] },
  };
}

async function bracketFile(c) {
  const { rounds, champion } = svc.bracket(c.id);
  return new AttachmentBuilder(await bracketCard(c.name, rounds, champion), { name: 'bracket.png', description: `${c.name} 대진표` });
}

const roundName = (count) => (count === 1 ? '결승' : count === 2 ? '준결승' : `${count * 2}강`);
function playable(c) {
  const { rounds } = svc.bracket(c.id);
  return rounds.flatMap((list, r) => list
    .filter((m) => m.p1 && m.p2 && !rounds[r + 1]?.[m.slot >> 1].winner)
    .map((m) => ({
      open: !m.winner, value: `${m.round}-${m.slot}`,
      name: `${roundName(list.length)} ${m.slot + 1}경기: ${m.p1.name} 대 ${m.p2.name}${m.winner ? ' (수정)' : ''}`,
    }))).sort((a, b) => b.open - a.open);
}

async function refreshLobby(i, c, closed) {
  if (!c.message) return;
  await i.channel.messages.edit(c.message, lobby(c, closed)).catch(() => {});
}

const score = (name, desc) => (o) => o.setName(name).setDescription(desc).setMinValue(0).setMaxValue(9999).setRequired(true);
const 대회 = {
  data: new Slash().setName('대회').setDescription('토너먼트를 엽니다 (채널마다 하나씩)')
    .addSubcommand((s) => s.setName('생성').setDescription('참가 신청을 받습니다')
      .addStringOption((o) => o.setName('이름').setDescription('대회 이름').setMaxLength(60).setRequired(true))
      .addIntegerOption((o) => o.setName('정원').setDescription('최대 인원 (비우면 서버 기본값)').setMinValue(2).setMaxValue(64))
      .addIntegerOption((o) => o.setName('상금').setDescription('우승자에게 새로 지급할 LEVC (서버 관리 권한 필요)').setMinValue(0).setMaxValue(MAX_AMOUNT)))
    .addSubcommand((s) => s.setName('시작').setDescription('신청을 마감하고 대진을 추첨합니다'))
    .addSubcommand((s) => s.setName('대진표').setDescription('대진표를 봅니다'))
    .addSubcommand((s) => s.setName('결과').setDescription('경기 결과를 기록하거나 고칩니다')
      .addStringOption((o) => o.setName('경기').setDescription('경기 선택').setAutocomplete(true).setRequired(true))
      .addIntegerOption(score('왼쪽점수', '먼저 적힌 선수의 점수')).addIntegerOption(score('오른쪽점수', '나중에 적힌 선수의 점수')))
    .addSubcommand((s) => s.setName('취소').setDescription('대회를 취소합니다')),
  autocomplete: (i) => suggest(i, playable(svc.activeCup(i.guildId, i.channelId))),
  async execute(i) {
    const sub = i.options.getSubcommand();
    if (sub !== '대진표') needHost(i);
    if (sub === '생성') {
      const prize = i.options.getInteger('상금') ?? 0;
      if (prize) need(i, PERM.ManageGuild, '서버 관리하기');
      const c = svc.createCup({ guild: i.guildId, channel: i.channelId, name: i.options.getString('이름'), max: i.options.getInteger('정원') ?? settings(i.guildId).cupMax, prize, host: i.user.id });
      await i.reply(lobby(c));
      svc.setCupMessage(c.id, (await i.fetchReply()).id);
      return;
    }
    const c = svc.activeCup(i.guildId, i.channelId);
    if (sub === '취소') {
      svc.cancelCup(c.id);
      if (c.status === 'open') await refreshLobby(i, c, true);
      return i.reply({ embeds: [embed(`${c.name} 취소`, null, COLOR.danger)] });
    }
    if (sub === '시작') {
      svc.startCup(c.id);
      await i.deferReply();
      await refreshLobby(i, c, true);
      return i.editReply({
        content: svc.entrants(c.id).map((e) => `<@${e.user}>`).join(' '),
        files: [await bracketFile(c)],
      });
    }
    if (c.status === 'open') throw new UserError('아직 시작하지 않은 대회입니다.');
    if (sub === '대진표') {
      await i.deferReply();
      return i.editReply({ files: [await bracketFile(c)] });
    }
    const match = /^(\d)-(\d{1,2})$/.exec(i.options.getString('경기'));
    if (!match) throw new UserError('경기는 목록에서 골라 주세요.');
    const { winner, final } = svc.reportMatch(c.id, Number(match[1]), Number(match[2]), i.options.getInteger('왼쪽점수'), i.options.getInteger('오른쪽점수'));
    await i.deferReply();
    return i.editReply({
      embeds: [embed(final ? `${c.name} 우승` : '경기 결과', `<@${winner}> ${final ? `우승${c.prize ? `, 상금 **${money(c.prize)}**` : ''}` : '승리'}`)],
      files: [await bracketFile(c)],
    });
  },
};

// ── 투표
function pollView(p) {
  const { counts, voters } = svc.tally(p.id);
  const total = counts.reduce((a, b) => a + b, 0);
  const top = Math.max(...counts);
  const lines = p.options.map((o, n) => {
    const share = total ? counts[n] / total : 0;
    const filled = Math.round(share * 12);
    const win = p.closed && top && counts[n] === top;
    return `${win ? '**' : ''}${escapeMd(o)}${win ? '**' : ''}\n\`${'█'.repeat(filled)}${'░'.repeat(12 - filled)}\` ${counts[n]}표 (${Math.round(share * 100)}%)`;
  });
  const rows = [];
  if (!p.closed) {
    p.options.forEach((o, n) => {
      if (n % 5 === 0) rows.push(new ActionRowBuilder());
      rows.at(-1).addComponents(button(`poll:${p.id}:${n}`, o));
    });
    rows.push(row(button(`poll:${p.id}:end`, '투표 끝내기', ButtonStyle.Danger)));
  }
  return {
    embeds: [embed(p.question, `${lines.join('\n\n')}\n\n${voters}명 참여 · ${p.multi ? '여러 개 선택' : '하나만 선택'} · ${p.closed ? '종료됨' : `${stamp(p.ends_at)} 종료`}`, p.closed ? COLOR.ink : COLOR.main)],
    components: rows,
  };
}

const 투표 = {
  data: new Slash().setName('투표').setDescription('버튼 투표를 엽니다')
    .addStringOption((o) => o.setName('주제').setDescription('투표 주제').setMaxLength(200).setRequired(true))
    .addStringOption((o) => o.setName('항목').setDescription('쉼표로 구분 (2개에서 10개)').setMaxLength(800).setRequired(true))
    .addIntegerOption((o) => o.setName('분').setDescription('진행 시간(분), 비우면 서버 기본값').setMinValue(1).setMaxValue(43_200))
    .addBooleanOption((o) => o.setName('복수선택').setDescription('여러 항목을 고를 수 있게 합니다')),
  async execute(i) {
    const options = [...new Set(i.options.getString('항목').split(/[,，]/).map((s) => s.trim()).filter(Boolean))];
    if (options.length < 2 || options.length > 10) throw new UserError('항목은 쉼표로 나눠 2개에서 10개까지 적어 주세요.');
    if (options.some((o) => o.length > 80)) throw new UserError('항목 하나는 80자까지입니다.');
    const p = svc.createPoll({
      guild: i.guildId, channel: i.channelId, question: i.options.getString('주제'), options,
      multi: i.options.getBoolean('복수선택') ?? false, endsAt: Date.now() + (i.options.getInteger('분') ?? settings(i.guildId).pollMinutes) * 60_000, host: i.user.id,
    });
    await i.reply(pollView(p));
    svc.setPollMessage(p.id, (await i.fetchReply()).id);
  },
};

// ── 점수
const boardOption = (o) => o.setName('종목').setDescription('점수판 이름 (기본: 종합)').setMaxLength(40).setAutocomplete(true);
const 점수 = {
  data: new Slash().setName('점수').setDescription('종목별 점수판을 관리합니다')
    .addSubcommand((s) => s.setName('주기').setDescription('점수를 더합니다 (음수면 뺍니다)')
      .addUserOption((o) => o.setName('유저').setDescription('대상').setRequired(true))
      .addIntegerOption((o) => o.setName('점수').setDescription('더할 점수').setMinValue(-1_000_000).setMaxValue(1_000_000).setRequired(true))
      .addStringOption(boardOption))
    .addSubcommand((s) => s.setName('순위').setDescription('점수 순위를 봅니다').addStringOption(boardOption))
    .addSubcommand((s) => s.setName('초기화').setDescription('점수판 하나를 비웁니다').addStringOption((o) => boardOption(o).setRequired(true))),
  autocomplete: (i) => suggest(i, svc.boards(i.guildId).map((b) => ({ name: b, value: b }))),
  execute(i) {
    const sub = i.options.getSubcommand();
    const board = i.options.getString('종목')?.trim() || '종합';
    if (sub === '순위') {
      const rows = svc.ranking(i.guildId, board).map((r) => `${r.place}위 <@${r.user}> · ${r.points.toLocaleString('ko-KR')}점`);
      return i.reply({ embeds: [embed(`${board} 순위`, rows.join('\n') || '아직 점수가 없습니다.')] });
    }
    needHost(i);
    if (sub === '초기화') {
      if (!svc.resetBoard(i.guildId, board)) throw new UserError('그런 점수판이 없습니다.');
      return i.reply({ embeds: [embed(`${board} 초기화`, null, COLOR.danger)] });
    }
    const [user, points] = [i.options.getUser('유저'), i.options.getInteger('점수')];
    const total = svc.addScore(i.guildId, board, user.id, points);
    return i.reply({ embeds: [embed(`${points > 0 ? '+' : ''}${points}점`, `<@${user.id}> · ${escapeMd(board)} 합계 ${total.toLocaleString('ko-KR')}점`)] });
  },
};

export const commands = [대회, 투표, 점수];

export const buttons = {
  async cup(i, act, id) {
    const c = svc.cup(Number(id));
    if (!c) throw new UserError('없는 대회입니다.');
    if (act === 'join') svc.joinCup(c.id, i.user.id, i.member.displayName);
    else svc.leaveCup(c.id, i.user.id);
    return i.update(lobby(c));
  },
  async poll(i, id, option) {
    const p = svc.poll(Number(id));
    if (!p) throw new UserError('없는 투표입니다.');
    if (option === 'end') {
      if (i.user.id !== p.host) needHost(i);
      svc.closePoll(p.id);
    } else svc.vote(p.id, i.user.id, Number(option));
    return i.update(pollView(svc.poll(p.id)));
  },
};

export function register(client) {
  // 재시작 중에 끝난 투표도 다음 점검에서 마감된다
  setInterval(async () => {
    for (const p of client.isReady() ? svc.duePolls() : []) {
      svc.closePoll(p.id);
      try {
        const channel = await client.channels.fetch(p.channel);
        if (p.message) await channel.messages.edit(p.message, pollView(svc.poll(p.id)));
      } catch (error) { console.error('[투표] 마감 표시 실패', error.message); }
    }
  }, 15_000).unref();
}
