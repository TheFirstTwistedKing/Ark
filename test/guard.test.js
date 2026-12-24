import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { after, test } from 'node:test';
import { AuditLogEvent, Collection, Events, PermissionsBitField } from 'discord.js';

process.env.ARK_DB = ':memory:';
const guard = await import('../src/security/guard.js');
const { saveSettings } = await import('../src/settings.js');
const { db } = await import('../src/db.js');
after(() => db.close());

const client = Object.assign(new EventEmitter(), { user: { id: 'bot' } });
guard.register(client);

function guild(id) {
  const g = { id, ownerId: 'owner', client, name: id, logs: [], members: { fetch: async () => g.member } };
  g.channels = { cache: new Map([['log', { send: async (m) => g.logs.push(m.embeds[0].data.title) }]]) };
  saveSettings(id, { logChannel: 'log' });
  return g;
}
const joiner = (g, id, age = 1e12) => {
  const m = { id, guild: g, kickable: true, kicked: false, user: { bot: false, createdTimestamp: Date.now() - age } };
  m.kick = async () => { m.kicked = true; };
  return m;
};

test('레이드: 기준 인원이 몰리면 전원 추방하고, 해제할 때까지 신규도 추방한다', async () => {
  const g = guild('raid');
  const group = Array.from({ length: 10 }, (_, n) => joiner(g, `r${n}`));
  group.slice(0, 9).forEach((m) => client.emit(Events.GuildMemberAdd, m));
  await wait(5);
  assert.ok(group.every((m) => !m.kicked));
  client.emit(Events.GuildMemberAdd, group[9]);
  await wait(5);
  assert.ok(group.every((m) => m.kicked));
  assert.deepEqual(g.logs, ['레이드 감지']);
  const late = joiner(g, 'late');
  client.emit(Events.GuildMemberAdd, late);
  await wait(5);
  assert.ok(late.kicked);
  guard.endRaid('raid');
  const normal = joiner(g, 'normal');
  client.emit(Events.GuildMemberAdd, normal);
  await wait(5);
  assert.ok(!normal.kicked);
});

test('테러: 관리자 계정이 채널을 연달아 지우면 역할을 회수한다. 주인과 신뢰 대상은 제외', async () => {
  const g = guild('nuke');
  const done = [];
  g.member = {
    user: { bot: false }, timeout: async () => done.push('timeout'),
    roles: { cache: new Collection([['a', { id: 'a', managed: false }], ['m', { id: 'm', managed: true }]]), set: async (r) => done.push([...r.keys()].join()) },
  };
  const hit = async (executorId, n) => {
    for (let k = 0; k < n; k++) client.emit(Events.GuildAuditLogEntryCreate, { action: AuditLogEvent.ChannelDelete, executorId }, g);
    await wait(5);
  };
  await hit('owner', 9);
  await hit('bot', 9);
  saveSettings('nuke', { whitelist: ['friend'] });
  await hit('friend', 9);
  await hit('evil', 2);
  assert.deepEqual(done, []);
  await hit('evil', 1);
  assert.deepEqual(done, ['m', 'timeout']);
  assert.deepEqual(g.logs, ['서버 테러 감지']);

  let kicked = false;
  g.member = { user: { bot: true }, kick: async () => { kicked = true; } };
  await hit('evilbot', 3);
  assert.ok(kicked);
});

test('도배, 멘션, 초대 링크. 운영진은 제외', async () => {
  const g = guild('spam');
  const deleted = [];
  let timeouts = 0;
  const say = (author, content, { mentions = 0, perms = 0n } = {}) => client.emit(Events.MessageCreate, {
    guild: g, author: { id: author, bot: false }, content, channelId: 'c',
    member: { moderatable: true, permissions: new PermissionsBitField(perms), timeout: async () => { timeouts++; } },
    mentions: { users: { size: mentions }, roles: { size: 0 } }, delete: async () => { deleted.push(content); },
  });
  for (let n = 0; n < 6; n++) say('a', `말 ${n}`);
  await wait(5);
  assert.equal(deleted.length, 0);
  say('a', '말 6');
  await wait(5);
  assert.deepEqual([deleted.length, timeouts], [7, 1]);
  for (let n = 0; n < 4; n++) say('b', '똑같은 말');
  say('c', '여러분', { mentions: 6 });
  say('d', 'discord.gg/abcd');
  for (let n = 0; n < 9; n++) say('mod', 'discord.gg/abcd', { perms: PermissionsBitField.Flags.ManageMessages });
  await wait(5);
  assert.deepEqual([deleted.length, timeouts], [13, 3]);
});
