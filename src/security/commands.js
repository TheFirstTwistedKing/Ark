import { ChannelType, SlashCommandBuilder as Slash } from 'discord.js';
import { saveSettings, settings } from '../settings.js';
import { COLOR, EPHEMERAL, PERM, UserError, embed, stamp } from '../lib/util.js';
import { endRaid, raidUntil, report } from './guard.js';
import { penalty } from './rules.js';
import * as warnings from './warnings.js';

const userOption = (o) => o.setName('유저').setDescription('대상').setRequired(true);
const reasonOption = (o) => o.setName('사유').setDescription('사유').setMaxLength(300);
const reasonOf = (i) => i.options.getString('사유') ?? '사유 없음';

/** 역할 서열을 확인한 멤버를 돌려준다. 봇 권한으로 서열을 우회하지 못하게 막는다. */
async function targetMember(i, user) {
  const member = await i.guild.members.fetch(user.id).catch(() => null);
  if (!member) throw new UserError('서버에 없는 유저입니다.');
  checkRank(i, member);
  return member;
}
function checkRank(i, member) {
  if (member.id === i.user.id) throw new UserError('자기 자신에게는 쓸 수 없습니다.');
  if (member.id === i.client.user.id) throw new UserError('봇에게는 쓸 수 없습니다.');
  if (member.id === i.guild.ownerId) throw new UserError('서버 주인에게는 쓸 수 없습니다.');
  if (i.user.id !== i.guild.ownerId && member.roles.highest.comparePositionTo(i.member.roles.highest) >= 0) {
    throw new UserError('나와 같거나 높은 역할을 가진 사람에게는 쓸 수 없습니다.');
  }
}
const able = (ok) => { if (!ok) throw new UserError('봇 권한이 부족합니다. 봇의 역할을 대상보다 위로 올리고 권한을 확인해 주세요.'); };

async function done(i, title, text, color = COLOR.main) {
  await i.editReply({ embeds: [embed(title, text, color)] });
  await report(i.guild, title, `${text}\n담당: <@${i.user.id}>`);
}

const 경고 = {
  data: new Slash().setName('경고').setDescription('경고를 관리합니다').setDefaultMemberPermissions(PERM.ModerateMembers)
    .addSubcommand((s) => s.setName('추가').setDescription('경고를 줍니다').addUserOption(userOption).addStringOption((o) => reasonOption(o).setRequired(true)))
    .addSubcommand((s) => s.setName('목록').setDescription('경고 기록을 봅니다').addUserOption(userOption))
    .addSubcommand((s) => s.setName('취소').setDescription('경고를 하나 지웁니다')
      .addIntegerOption((o) => o.setName('번호').setDescription('목록에 나오는 경고 번호').setMinValue(1).setRequired(true))),
  permission: [PERM.ModerateMembers, '멤버 타임아웃'],
  async execute(i) {
    const sub = i.options.getSubcommand();
    if (sub === '목록') {
      const user = i.options.getUser('유저');
      const rows = warnings.list(i.guildId, user.id);
      const text = rows.slice(0, 15).map((w) => `**#${w.id}** ${w.reason}\n<@${w.moderator}> · ${stamp(w.at)}`).join('\n\n');
      return i.reply({ embeds: [embed(`경고 ${rows.length}회`, `<@${user.id}>\n\n${text || '기록이 없습니다.'}`)], flags: EPHEMERAL });
    }
    if (sub === '취소') {
      const id = i.options.getInteger('번호');
      if (!warnings.cancel(i.guildId, id)) throw new UserError('그런 번호의 경고가 없습니다.');
      await i.deferReply();
      return done(i, '경고 취소', `경고 #${id}`, COLOR.ok);
    }
    await i.deferReply();
    const user = i.options.getUser('유저');
    if (user.bot) throw new UserError('봇에게는 경고를 줄 수 없습니다.');
    const member = await targetMember(i, user);
    const count = warnings.add(i.guildId, user.id, i.user.id, reasonOf(i));
    const action = penalty(count, settings(i.guildId));
    let result = '';
    if (action) {
      const run = {
        // 추방·차단 권한이 없는 담당자의 경고가 추방·차단으로 번지지 않게 한다
        timeout: () => member.moderatable && member.timeout(settings(i.guildId).warnTimeoutMinutes * 60_000, `경고 ${count}회`),
        kick: () => i.memberPermissions.has(PERM.KickMembers) && member.kickable && member.kick(`경고 ${count}회`),
        ban: () => i.memberPermissions.has(PERM.BanMembers) && member.bannable && member.ban({ reason: `경고 ${count}회` }),
      }[action];
      const label = { timeout: `${settings(i.guildId).warnTimeoutMinutes}분 타임아웃`, kick: '추방', ban: '차단' }[action];
      const ok = await Promise.resolve(run()).catch(() => false);
      result = ok ? `\n누적 처벌: **${label}**` : `\n누적 처벌(${label})은 권한이 부족해 적용하지 못했습니다.`;
    }
    return done(i, `경고 ${count}회`, `<@${user.id}>\n사유: ${reasonOf(i)}${result}`);
  },
};

const 타임아웃 = {
  data: new Slash().setName('타임아웃').setDescription('유저를 잠시 말하지 못하게 합니다').setDefaultMemberPermissions(PERM.ModerateMembers)
    .addUserOption(userOption)
    .addIntegerOption((o) => o.setName('분').setDescription('시간(분), 0이면 해제, 최대 28일').setMinValue(0).setMaxValue(40320).setRequired(true))
    .addStringOption(reasonOption),
  permission: [PERM.ModerateMembers, '멤버 타임아웃'],
  async execute(i) {
    await i.deferReply();
    const member = await targetMember(i, i.options.getUser('유저'));
    const minutes = i.options.getInteger('분');
    able(member.moderatable);
    await member.timeout(minutes ? minutes * 60_000 : null, reasonOf(i));
    return done(i, minutes ? '타임아웃' : '타임아웃 해제', `<@${member.id}>${minutes ? ` · ${stamp(Date.now() + minutes * 60_000)} 해제` : ''}\n사유: ${reasonOf(i)}`);
  },
};

const 추방 = {
  data: new Slash().setName('추방').setDescription('유저를 서버에서 내보냅니다').setDefaultMemberPermissions(PERM.KickMembers)
    .addUserOption(userOption).addStringOption(reasonOption),
  permission: [PERM.KickMembers, '멤버 추방하기'],
  async execute(i) {
    await i.deferReply();
    const member = await targetMember(i, i.options.getUser('유저'));
    able(member.kickable);
    await member.kick(reasonOf(i));
    return done(i, '추방', `<@${member.id}>\n사유: ${reasonOf(i)}`, COLOR.danger);
  },
};

const 차단 = {
  data: new Slash().setName('차단').setDescription('유저를 차단합니다. 서버에 없는 유저도 됩니다').setDefaultMemberPermissions(PERM.BanMembers)
    .addUserOption(userOption).addStringOption(reasonOption)
    .addIntegerOption((o) => o.setName('메시지삭제').setDescription('최근 며칠치 메시지를 지울까요?').setMinValue(0).setMaxValue(7)),
  permission: [PERM.BanMembers, '멤버 차단하기'],
  async execute(i) {
    await i.deferReply();
    const user = i.options.getUser('유저');
    const member = await i.guild.members.fetch(user.id).catch(() => null);
    if (member) {
      checkRank(i, member);
      able(member.bannable);
    } else able(i.guild.members.me.permissions.has(PERM.BanMembers));
    await i.guild.members.ban(user.id, { reason: reasonOf(i), deleteMessageSeconds: (i.options.getInteger('메시지삭제') ?? 0) * 86_400 });
    return done(i, '차단', `<@${user.id}>\n사유: ${reasonOf(i)}`, COLOR.danger);
  },
};

const 차단해제 = {
  data: new Slash().setName('차단해제').setDescription('차단을 풉니다').setDefaultMemberPermissions(PERM.BanMembers)
    .addStringOption((o) => o.setName('유저아이디').setDescription('유저 ID 숫자').setMinLength(17).setMaxLength(20).setRequired(true)),
  permission: [PERM.BanMembers, '멤버 차단하기'],
  async execute(i) {
    const id = i.options.getString('유저아이디');
    if (!/^\d+$/.test(id)) throw new UserError('유저 ID는 숫자여야 합니다.');
    await i.deferReply();
    await i.guild.bans.remove(id).catch(() => { throw new UserError('차단 목록에 없거나 봇 권한이 부족합니다.'); });
    return done(i, '차단 해제', `<@${id}>`, COLOR.ok);
  },
};

const 청소 = {
  data: new Slash().setName('청소').setDescription('최근 메시지를 지웁니다 (14일 이내)').setDefaultMemberPermissions(PERM.ManageMessages)
    .addIntegerOption((o) => o.setName('개수').setDescription('확인할 최근 메시지 수').setMinValue(1).setMaxValue(100).setRequired(true))
    .addUserOption((o) => o.setName('유저').setDescription('이 사람의 메시지만')),
  permission: [PERM.ManageMessages, '메시지 관리하기'],
  async execute(i) {
    await i.deferReply({ flags: EPHEMERAL });
    able(i.appPermissions.has([PERM.ManageMessages, PERM.ReadMessageHistory]));
    const user = i.options.getUser('유저');
    const found = await i.channel.messages.fetch({ limit: i.options.getInteger('개수') });
    const removed = await i.channel.bulkDelete(found.filter((m) => !m.pinned && (!user || m.author.id === user.id)), true);
    return done(i, '메시지 청소', `<#${i.channelId}> · ${removed.size}개 삭제`, COLOR.ok);
  },
};

const 채널잠금 = {
  data: new Slash().setName('채널잠금').setDescription('이 채널의 채팅을 잠그거나 풉니다').setDefaultMemberPermissions(PERM.ManageChannels)
    .addBooleanOption((o) => o.setName('잠금').setDescription('True면 잠금, False면 해제').setRequired(true)),
  permission: [PERM.ManageChannels, '채널 관리하기'],
  async execute(i) {
    if (i.channel.isThread()) throw new UserError('스레드에서는 쓸 수 없습니다.');
    const lock = i.options.getBoolean('잠금');
    const { locks } = settings(i.guildId);
    if (lock === i.channelId in locks) throw new UserError(lock ? '이미 잠긴 채널입니다.' : '이 명령으로 잠근 채널이 아닙니다.');
    await i.deferReply();
    able(i.appPermissions.has(PERM.ManageRoles | PERM.ManageChannels));
    const everyone = i.guild.roles.everyone;
    const over = i.channel.permissionOverwrites.cache.get(everyone.id);
    const before = over?.allow.has(PERM.SendMessages) ? true : over?.deny.has(PERM.SendMessages) ? false : null;
    await i.channel.permissionOverwrites.edit(everyone, { SendMessages: lock ? false : locks[i.channelId] });
    const next = { ...locks };
    if (lock) next[i.channelId] = before;
    else delete next[i.channelId];
    saveSettings(i.guildId, { locks: next });
    return done(i, lock ? '채널 잠금' : '채널 잠금 해제', `<#${i.channelId}>`, lock ? COLOR.danger : COLOR.ok);
  },
};

const TOGGLES = { 레이드방지: 'antiRaid', 테러방지: 'antiNuke', 도배방지: 'antiSpam', 초대링크차단: 'blockInvites' };
const NUMBERS = {
  레이드인원: ['raidJoins', '10초 안에 몇 명이 들어오면 레이드인가', 3, 100],
  테러횟수: ['nukeActions', '10초 안에 파괴 행위 몇 번이면 차단하는가', 2, 20],
  최소계정일수: ['minAccountDays', '생성된 지 며칠 안 된 계정 추방 (0이면 끔)', 0, 365],
  경고타임아웃: ['warnTimeout', '경고 몇 회에 타임아웃 (0이면 끔)', 0, 50],
  경고추방: ['warnKick', '경고 몇 회에 추방 (0이면 끔)', 0, 50],
  경고차단: ['warnBan', '경고 몇 회에 차단 (0이면 끔)', 0, 50],
};
const 보안 = {
  data: new Slash().setName('보안').setDescription('자동 보안을 설정합니다').setDefaultMemberPermissions(PERM.Administrator)
    .addSubcommand((s) => s.setName('상태').setDescription('현재 설정과 봇 권한을 점검합니다'))
    .addSubcommand((s) => {
      s.setName('설정').setDescription('입력한 항목만 바꿉니다')
        .addChannelOption((o) => o.setName('로그채널').setDescription('보안 기록을 보낼 채널').addChannelTypes(ChannelType.GuildText));
      for (const name of Object.keys(TOGGLES)) s.addBooleanOption((o) => o.setName(name).setDescription(`${name} 켜기/끄기`));
      for (const [name, [, desc, min, max]] of Object.entries(NUMBERS)) s.addIntegerOption((o) => o.setName(name).setDescription(desc).setMinValue(min).setMaxValue(max));
      return s;
    })
    .addSubcommand((s) => s.setName('신뢰').setDescription('자동 제재에서 제외할 유저나 봇을 넣거나 뺍니다').addUserOption(userOption))
    .addSubcommand((s) => s.setName('레이드해제').setDescription('레이드 모드를 바로 끝냅니다')),
  permission: [PERM.Administrator, '관리자'],
  async execute(i) {
    const sub = i.options.getSubcommand();
    const s = settings(i.guildId);
    if (sub === '레이드해제') {
      if (!raidUntil(i.guildId)) throw new UserError('레이드 모드가 아닙니다.');
      endRaid(i.guildId);
      return i.reply({ embeds: [embed('레이드 모드 해제', null, COLOR.ok)] });
    }
    if (sub === '신뢰') {
      // 탈취된 관리자 계정이 스스로를 제외 목록에 넣는 것을 막는다
      if (i.user.id !== i.guild.ownerId) throw new UserError('신뢰 목록은 서버 주인만 바꿀 수 있습니다.');
      const user = i.options.getUser('유저');
      const has = s.whitelist.includes(user.id);
      saveSettings(i.guildId, { whitelist: has ? s.whitelist.filter((x) => x !== user.id) : [...s.whitelist, user.id] });
      return i.reply({ embeds: [embed(has ? '신뢰 목록에서 제외' : '신뢰 목록에 추가', `<@${user.id}>`, COLOR.ok)], flags: EPHEMERAL });
    }
    if (sub === '설정') {
      const patch = {};
      const channel = i.options.getChannel('로그채널');
      if (channel) {
        if (!channel.permissionsFor(i.guild.members.me).has([PERM.ViewChannel, PERM.SendMessages, PERM.EmbedLinks])) throw new UserError('봇이 그 채널에 글을 쓸 수 없습니다.');
        patch.logChannel = channel.id;
      }
      for (const [name, key] of Object.entries(TOGGLES)) if (i.options.getBoolean(name) != null) patch[key] = i.options.getBoolean(name);
      for (const [name, [key]] of Object.entries(NUMBERS)) if (i.options.getInteger(name) != null) patch[key] = i.options.getInteger(name);
      if (!Object.keys(patch).length) throw new UserError('바꿀 항목을 하나 이상 입력해 주세요.');
      if ((patch.antiNuke != null || patch.nukeActions != null) && i.user.id !== i.guild.ownerId) throw new UserError('테러 방지 설정은 서버 주인만 바꿀 수 있습니다.');
      saveSettings(i.guildId, patch);
      await report(i.guild, '보안 설정 변경', `담당: <@${i.user.id}>`);
    }
    return i.reply({ embeds: [status(i)], flags: EPHEMERAL });
  },
};

const REQUIRED = {
  '감사 로그 보기': PERM.ViewAuditLog, '역할 관리하기': PERM.ManageRoles, '멤버 추방하기': PERM.KickMembers,
  '멤버 차단하기': PERM.BanMembers, '멤버 타임아웃': PERM.ModerateMembers, '메시지 관리하기': PERM.ManageMessages, '채널 관리하기': PERM.ManageChannels,
};
function status(i) {
  const s = settings(i.guildId);
  const me = i.guild.members.me;
  const missing = Object.entries(REQUIRED).filter(([, p]) => !me.permissions.has(p)).map(([n]) => n);
  const above = i.guild.roles.cache.filter((r) => !r.managed && r.comparePositionTo(me.roles.highest) > 0).size;
  const problems = [
    missing.length && `없는 권한: ${missing.join(', ')}`,
    above && `봇보다 높은 역할이 ${above}개 있어 그 역할을 가진 사람은 막지 못합니다.`,
    !s.logChannel && '로그 채널이 없습니다. 긴급 알림만 서버 주인 DM으로 갑니다.',
  ].filter(Boolean);
  return embed(problems.length ? '보안: 확인 필요' : '보안: 정상', problems.join('\n') || '필요한 권한이 모두 있습니다.', problems.length ? COLOR.danger : COLOR.ok).addFields(
    { name: '자동 보안', value: Object.entries(TOGGLES).map(([n, k]) => `${n}: **${s[k] ? '켜짐' : '꺼짐'}**`).join('\n'), inline: true },
    { name: '기준', value: Object.entries(NUMBERS).map(([n, [k]]) => `${n}: **${s[k] || '꺼짐'}**`).join('\n'), inline: true },
    { name: '기타', value: `로그: ${s.logChannel ? `<#${s.logChannel}>` : '없음'}\n신뢰: ${s.whitelist.slice(0, 20).map((x) => `<@${x}>`).join(' ') || '없음'}\n레이드 모드: ${raidUntil(i.guildId) ? `${stamp(raidUntil(i.guildId))} 종료` : '아님'}` },
  );
}

export const commands = [경고, 타임아웃, 추방, 차단, 차단해제, 청소, 채널잠금, 보안];
