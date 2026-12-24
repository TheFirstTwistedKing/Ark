import { AuditLogEvent, Events, PermissionFlagsBits as P } from 'discord.js';
import { settings } from '../settings.js';
import { COLOR, embed, stamp } from '../lib/util.js';
import { SPAM, Window, hasInvite } from './rules.js';

const joins = new Window(10_000);
const destructive = new Window(10_000);
const floods = new Window(SPAM.windowMs);
const repeats = new Window(SPAM.repeatWindowMs);
const raids = new Map(); // guildId -> 종료 시각

export const raidUntil = (guild) => ((raids.get(guild) ?? 0) > Date.now() ? raids.get(guild) : 0);
export const endRaid = (guild) => raids.delete(guild);

/** 로그 채널이 없거나 못 쓰는 상태면 긴급 알림은 서버 주인에게 DM으로 보낸다. */
export async function report(guild, title, text, { color = COLOR.ink, urgent = false } = {}) {
  const e = embed(title, text, color).setTimestamp();
  const id = settings(guild.id).logChannel;
  const channel = id && guild.channels.cache.get(id);
  try {
    if (!channel) throw new Error('로그 채널 없음');
    await channel.send({ embeds: [e], content: urgent ? `<@${guild.ownerId}>` : undefined, allowedMentions: { users: [guild.ownerId] } });
  } catch {
    if (!urgent) return;
    const owner = await guild.fetchOwner().catch(() => null);
    await owner?.send({ content: `서버: ${guild.name}`, embeds: [e] }).catch((error) => console.error('[보안] 알림 전송 실패', error.message));
  }
}

const trusted = (guild, id) => id === guild.ownerId || id === guild.client.user.id || settings(guild.id).whitelist.includes(id);

async function onJoin(member) {
  const { guild } = member;
  const s = settings(guild.id);
  if (member.user.bot || trusted(guild, member.id)) return;
  const kick = async (reason) => {
    if (!member.kickable) return false;
    return member.kick(reason).then(() => true, () => false);
  };

  if (s.minAccountDays && Date.now() - member.user.createdTimestamp < s.minAccountDays * 86_400_000) {
    const ok = await kick(`생성 ${s.minAccountDays}일 미만 계정`);
    return report(guild, ok ? '신규 계정 추방' : '신규 계정 추방 실패', `<@${member.id}> · 계정 생성 ${stamp(member.user.createdTimestamp)}`);
  }
  if (!s.antiRaid) return;
  if (raidUntil(guild.id)) return void await kick('레이드 모드');

  const recent = joins.add(guild.id, member);
  if (recent.length < s.raidJoins) return;
  raids.set(guild.id, Date.now() + s.raidMinutes * 60_000);
  joins.clear(guild.id);
  const results = await Promise.all(recent.map((m) => (m.kickable ? m.kick('레이드 감지').then(() => true, () => false) : false)));
  await report(guild, '레이드 감지', `10초 안에 ${recent.length}명이 들어왔습니다. ${results.filter(Boolean).length}명을 추방했고, ${stamp(raids.get(guild.id))}까지 새로 들어오는 사람도 추방합니다.\n오탐이면 \`/보안 레이드해제\`를 쓰세요.`, { color: COLOR.danger, urgent: true });
}

const DESTRUCTIVE = new Map([
  [AuditLogEvent.ChannelDelete, '채널 삭제'], [AuditLogEvent.ChannelCreate, '채널 생성'],
  [AuditLogEvent.RoleDelete, '역할 삭제'], [AuditLogEvent.MemberBanAdd, '차단'],
  [AuditLogEvent.MemberKick, '추방'], [AuditLogEvent.WebhookCreate, '웹훅 생성'],
]);

async function onAudit(entry, guild) {
  const s = settings(guild.id);
  const label = DESTRUCTIVE.get(entry.action);
  if (!s.antiNuke || !label || !entry.executorId || trusted(guild, entry.executorId)) return;
  const key = `${guild.id}:${entry.executorId}`;
  const actions = destructive.add(key, label);
  if (actions.length < s.nukeActions) return;
  destructive.clear(key);

  const member = await guild.members.fetch(entry.executorId).catch(() => null);
  let result = '서버에 없는 계정이라 조치하지 못했습니다.';
  if (member) {
    try {
      if (member.user.bot) {
        await member.kick('서버 테러 감지');
        result = '봇을 추방했습니다.';
      } else {
        // 관리자는 타임아웃이 안 되므로 역할부터 회수한다
        await member.roles.set(member.roles.cache.filter((r) => r.managed && r.id !== guild.id), '서버 테러 감지');
        result = '역할을 모두 회수했습니다.';
        await member.timeout(24 * 3600_000, '서버 테러 감지');
        result = '역할을 모두 회수하고 24시간 타임아웃했습니다.';
      }
    } catch (error) {
      result += ` 일부 조치가 실패했습니다(${error.message}). 봇 역할을 가장 위로 올려 주세요.`;
    }
  }
  await report(guild, '서버 테러 감지', `<@${entry.executorId}> · 10초 안에 ${actions.join(', ')}\n${result}`, { color: COLOR.danger, urgent: true });
}

const exempt = (message) => !message.guild || message.author?.bot || message.webhookId || !message.member
  || trusted(message.guild, message.author.id) || message.member.permissions.has(P.ManageMessages);

async function onMessage(message) {
  if (exempt(message)) return;
  const s = settings(message.guild.id);
  if (s.blockInvites && hasInvite(message.content)) return dropInvite(message);
  if (!s.antiSpam) return;

  const key = `${message.guild.id}:${message.author.id}`;
  const mentions = message.mentions.users.size + message.mentions.roles.size;
  const recent = floods.add(key, message);
  const same = message.content ? repeats.add(key, message).filter((m) => m.content === message.content) : [];
  const reason = mentions >= s.spamMentions ? '멘션 도배' : recent.length >= s.spamMessages ? '메시지 도배' : same.length >= s.spamRepeats ? '같은 말 반복' : null;
  if (!reason) return;
  floods.clear(key);
  repeats.clear(key);
  const targets = new Set([...recent, ...same, message]);
  const timed = message.member.moderatable
    && await message.member.timeout(s.spamTimeout * 60_000, reason).then(() => true, () => false);
  await Promise.all([...targets].map((m) => m.delete().catch(() => {})));
  await report(message.guild, reason, `<@${message.author.id}> · <#${message.channelId}>\n메시지 ${targets.size}개 삭제${timed ? `, ${s.spamTimeout}분 타임아웃` : ' (타임아웃 실패: 권한 확인 필요)'}`);
}

async function dropInvite(message) {
  const ok = await message.delete().then(() => true, () => false);
  await report(message.guild, ok ? '초대 링크 삭제' : '초대 링크 삭제 실패', `<@${message.author.id}> · <#${message.channelId}>`);
}

async function onEdit(_, message) {
  if (message.partial || exempt(message)) return;
  if (settings(message.guild.id).blockInvites && hasInvite(message.content)) await dropInvite(message);
}

export function register(client) {
  const on = (event, fn) => client.on(event, (...args) => fn(...args).catch((error) => console.error(`[보안] ${event}`, error)));
  on(Events.GuildMemberAdd, onJoin);
  on(Events.GuildAuditLogEntryCreate, onAudit);
  on(Events.MessageCreate, onMessage);
  on(Events.MessageUpdate, onEdit);
  setInterval(() => [joins, destructive, floods, repeats].forEach((w) => w.sweep()), 60_000).unref();
}
