import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

process.env.ARK_DB = ':memory:';
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'ark-'));
const rp = await import('../src/rp/service.js');
const cup = await import('../src/contest/service.js');
const { Window, hasInvite, penalty } = await import('../src/security/rules.js');
const { Queue } = await import('../src/music/queue.js');
const { openStream, toTarget } = await import('../src/music/source.js');
const { buttons, commandJson, dispatch } = await import('../src/dispatch.js');
const { db } = await import('../src/db.js');
const { PermissionsBitField } = await import('discord.js');
after(() => db.close());

const make = (g, u, name = u) => rp.createCharacter(g, u, { name, weapon: '녹슨 검', location: '기관실' });
const sum = (g) => rp.richest(g).reduce((n, r) => n + r.balance, 0);

test('송금은 총액을 보존하고 잔액 부족이면 되돌린다', () => {
  rp.wallet('e', 'a'); rp.wallet('e', 'b');
  rp.transfer('e', 'a', 'b', 400);
  assert.equal(rp.wallet('e', 'a').balance, 600);
  assert.throws(() => rp.transfer('e', 'a', 'b', 601), /잔액/);
  assert.throws(() => rp.transfer('e', 'a', 'b', -5), /1 이상/);
  assert.throws(() => rp.transfer('e', 'a', 'a', 5), /자기 자신/);
  assert.equal(sum('e'), 2000);
});

test('출석은 한국 날짜 기준 하루 한 번, 연속 보너스가 붙는다', () => {
  const t = Date.parse('2026-01-01T14:59:00Z'); // 한국 23:59
  assert.equal(rp.daily('d', 'a', t).amount, 500);
  assert.throws(() => rp.daily('d', 'a', t + 30_000), /이미/);
  assert.equal(rp.daily('d', 'a', t + 120_000).amount, 550);
  assert.equal(rp.daily('d', 'a', t + 5 * 86_400_000).streak, 1);
});

test('일하기와 사냥은 쿨다운을 지킨다', () => {
  make('h', 'a');
  const now = Date.now();
  rp.work('h', 'a', now);
  assert.throws(() => rp.work('h', 'a', now + 1000), /준비/);
  rp.work('h', 'a', now + 3600_000);
  const before = rp.wallet('h', 'a').balance;
  const r = rp.hunt('h', 'a', now, () => 0);
  assert.ok(r.win && rp.wallet('h', 'a').balance === before + r.reward);
  assert.throws(() => rp.hunt('h', 'a', now + 1000), /준비/);
  assert.equal(rp.hunt('h', 'a', now + 600_000, () => 0.999).win, false);
});

test('캐릭터: 시작 무기 제한, 구매, 장착', () => {
  assert.throws(() => rp.createCharacter('c', 'a', { name: 'x', weapon: '용접 창', location: '기관실' }), /시작 무기/);
  assert.throws(() => rp.createCharacter('c', 'a', { name: 'x', weapon: '녹슨 검', location: '심연 격벽' }), /시작 지점/);
  make('c', 'a');
  assert.throws(() => make('c', 'a'), /이미/);
  assert.throws(() => rp.buy('c', 'a', '강화 석궁'), /잔액/);
  rp.changeBalance('c', 'a', 5000, 't');
  assert.equal(rp.buy('c', 'a', '강화 석궁').balance, 3000);
  assert.throws(() => rp.buy('c', 'a', '강화 석궁'), /이미/);
  assert.equal(rp.equip('c', 'a', '강화 석궁').atk, 16);
  assert.throws(() => rp.removeWorldItem('c', 'weapon', '강화 석궁'), /쓰는 캐릭터/);
});

test('결투 판돈은 진 쪽에서 이긴 쪽으로만 간다', () => {
  make('f', 'a'); make('f', 'b');
  assert.equal(rp.duel('f', 'a', 'b', 300, () => 0).winner.user, 'a');
  assert.equal(rp.wallet('f', 'a').balance, 1300);
  assert.throws(() => rp.duel('f', 'a', 'b', 900), /두 사람 모두/);
});

test('토너먼트: 2~64명 모두 부전승을 포함해 정확히 n-1경기로 끝나고 상금은 한 번만 나간다', () => {
  for (let n = 2; n <= 64; n++) {
    const c = cup.createCup({ guild: `t${n}`, channel: 'c', name: 'x', max: 64, prize: 100, host: 'h' });
    for (let k = 0; k < n; k++) cup.joinCup(c.id, `u${k}`, `선수${k}`);
    cup.startCup(c.id);
    let played = 0;
    let champion;
    for (;;) {
      const m = cup.matches(c.id).find((x) => !x.winner && x.p1 && x.p2);
      if (!m) break;
      played++;
      const r = cup.reportMatch(c.id, m.round, m.slot, 2, 1);
      if (r.final) champion = r.winner;
    }
    assert.equal(played, n - 1, `${n}명`);
    assert.equal(cup.cup(c.id).status, 'done');
    assert.equal(rp.wallet(`t${n}`, champion).balance, 1100);
    assert.throws(() => cup.reportMatch(c.id, 0, 0, 3, 0), /진행 중/);
  }
});

test('경기 결과 수정은 다음 경기 전까지만 된다', () => {
  const c = cup.createCup({ guild: 'fix', channel: 'c', name: 'x', max: 4, prize: 0, host: 'h' });
  for (const u of ['a', 'b', 'c', 'd']) cup.joinCup(c.id, u, u);
  assert.throws(() => cup.joinCup(c.id, 'e', 'e'), /정원/);
  cup.startCup(c.id);
  cup.reportMatch(c.id, 0, 0, 1, 0);
  const { winner } = cup.reportMatch(c.id, 0, 0, 0, 1);
  assert.equal(cup.matches(c.id).find((m) => m.round === 1).p1, winner);
  assert.throws(() => cup.reportMatch(c.id, 0, 1, 1, 1), /동점/);
  cup.reportMatch(c.id, 0, 1, 1, 0);
  cup.reportMatch(c.id, 1, 0, 1, 0);
});

test('투표: 단일은 옮겨지고, 복수는 쌓이고, 끝나면 막힌다', () => {
  const base = { guild: 'p', channel: 'c', question: 'q', options: ['가', '나'], host: 'h', endsAt: Date.now() + 1e6 };
  const one = cup.createPoll({ ...base, multi: false });
  cup.vote(one.id, 'a', 0); cup.vote(one.id, 'a', 1);
  assert.deepEqual(cup.tally(one.id), { counts: [0, 1], voters: 1 });
  cup.vote(one.id, 'a', 1);
  assert.equal(cup.tally(one.id).voters, 0);
  const many = cup.createPoll({ ...base, multi: true });
  cup.vote(many.id, 'a', 0); cup.vote(many.id, 'a', 1);
  assert.deepEqual(cup.tally(many.id), { counts: [1, 1], voters: 1 });
  cup.closePoll(many.id);
  assert.throws(() => cup.vote(many.id, 'b', 0), /끝난/);
});

test('점수판은 누적되고 동점은 같은 순위다', () => {
  cup.addScore('s', '종합', 'a', 5);
  assert.equal(cup.addScore('s', '종합', 'a', -2), 3);
  cup.addScore('s', '종합', 'b', 3);
  assert.deepEqual(cup.ranking('s', '종합').map((r) => r.place), [1, 1]);
});

test('보안 판정', () => {
  const w = new Window(1000);
  w.add('k', 1, 0); w.add('k', 2, 500);
  assert.deepEqual(w.add('k', 3, 1200), [2, 3]);
  w.sweep(9999);
  assert.equal(w.map.size, 0);
  assert.ok(hasInvite('와 https://discord.gg/abc') && hasInvite('discord.com/invite/x') && !hasInvite('discord 좋아'));
  const s = { warnTimeout: 3, warnKick: 5, warnBan: 0 };
  assert.deepEqual([1, 3, 5, 99].map((n) => penalty(n, s)), [null, 'timeout', 'kick', 'kick']);
});

test('음악: 허용된 주소만 받고 옵션 주입을 막는다', () => {
  assert.equal(toTarget('아이유 밤편지'), 'ytsearch1:아이유 밤편지');
  assert.equal(toTarget('--exec rm'), 'ytsearch1:--exec rm');
  assert.equal(toTarget('Re: 제로 노래'), 'ytsearch1:Re: 제로 노래');
  assert.equal(toTarget('https://youtu.be/abc'), 'https://youtu.be/abc');
  for (const bad of ['http://169.254.169.254/', 'file:///etc/passwd', 'https://youtube.com.evil.io/x', 'http://youtube.com:8080/', 'http://a@youtube.com/']) assert.throws(() => toTarget(bad), /주소만/, bad);
});

test('음악 대기열: 반복과 건너뛰기', () => {
  const q = new Queue();
  ['a', 'b'].forEach((x) => q.add(x));
  assert.equal(q.next(), 'a');
  q.loop = 'one';
  assert.equal(q.next(), 'a');
  assert.equal(q.next({ forced: true }), 'b');
  q.loop = 'all';
  assert.equal(q.next(), 'b');
  assert.equal(q.next({ failed: true }), null);
});

test('음원 파일이 실제로 PCM으로 변환된다', async () => {
  const wav = path.join(process.env.DATA_DIR, 't.wav');
  const { writeFileSync } = await import('node:fs');
  const data = Buffer.alloc(44100 * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(44100, 24); head.writeUInt32LE(88200, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  writeFileSync(wav, Buffer.concat([head, data]));
  const s = openStream({ type: 'file', url: wav });
  let bytes = 0;
  for await (const chunk of s.stream) bytes += chunk.length;
  assert.ok(Math.abs(bytes - 48000 * 4) < 4000, `${bytes} ${s.errors}`);
});

test('명령어 정의가 디스코드 제한을 지킨다', () => {
  const list = commandJson();
  assert.ok(list.length <= 100);
  assert.equal(new Set(list.map((c) => c.name)).size, list.length);
});

// ── 가짜 상호작용으로 명령 전체 경로를 실행한다
const calls = [];
function fake(name, sub, opts = {}, { user = 'u1', admin = false, button, values, fields } = {}) {
  const val = (n) => opts[n] ?? null;
  const u = { id: user, bot: false };
  const state = { deferred: false, replied: false };
  const send = (kind) => async (payload) => {
    if (kind === 'defer') state.deferred = true; else state.replied = true;
    for (const e of payload?.embeds ?? []) e.toJSON();
    for (const c of payload?.components ?? []) c.toJSON();
    if (kind === 'modal') payload.toJSON();
    calls.push({ kind, payload });
  };
  return {
    commandName: name, customId: button, guildId: 'G', channelId: 'C', user: u,
    member: { displayName: user, voice: {}, roles: {} }, channel: { messages: { edit: async () => {} } },
    memberPermissions: new PermissionsBitField(admin ? PermissionsBitField.All : 0n),
    options: { getSubcommand: () => sub, getString: val, getInteger: val, getBoolean: val, getUser: val, getAttachment: val, getChannel: val },
    inCachedGuild: () => true, isAutocomplete: () => false, isChatInputCommand: () => !button, isMessageComponent: () => !!button, isModalSubmit: () => false,
    guild: { id: 'G', ownerId: 'boss', channels: { cache: new Map() } }, values, fields: { getTextInputValue: (n) => fields[n] }, showModal: send('modal'),
    get deferred() { return state.deferred; }, get replied() { return state.replied; },
    reply: send('reply'), editReply: send('edit'), update: send('update'), followUp: send('follow'), deferReply: send('defer'),
    fetchReply: async () => ({ id: 'M' }),
  };
}
const go = async (...args) => { await dispatch(fake(...args)); return calls.at(-1); };
const title = (c) => c.payload.embeds?.[0].data.title;
const text = (c) => c.payload.embeds?.[0].data.description ?? '';

test('명령 흐름: 캐릭터, 결투, 대회, 투표, 권한', async () => {
  const PNG = '89504e47';
  const isPng = (c) => c.payload.files[0].attachment.subarray(0, 4).toString('hex') === PNG;
  assert.ok(isPng(await go('캐릭터', '생성', { 이름: '레비', 무기: '녹슨 검', 시작지점: '기관실' })));
  await go('캐릭터', '생성', { 이름: '노아', 무기: '사냥용 활', 시작지점: '기관실' }, { user: 'u2' });
  assert.ok(isPng(await go('캐릭터', '보기')));
  for (const n of ['사냥', '출석', '일하기', '지갑', '부자순위', '도움말']) assert.notEqual(title(await go(n)), '안내', n);
  assert.notEqual(title(await go('상점', '목록')), '안내');
  assert.notEqual(title(await go('연기', null, { 대사: '안녕', 행동: '손을 흔든다' })), '안내');

  const ask = await go('결투', null, { 상대: { id: 'u2', bot: false }, 판돈: 100 });
  const id = ask.payload.components[0].components[0].data.custom_id;
  assert.match(text(await go(null, null, {}, { button: id })), /신청받은 사람만/);
  assert.match(title(await go(null, null, {}, { button: id, user: 'u2' })), /승리/);
  assert.match(title(await go(null, null, {}, { button: id, user: 'u2' })), /만료/);

  assert.match(text(await go('경제관리', null, { 작업: '지급', 유저: { id: 'u1' }, 금액: 5 })), /권한/);
  assert.match(text(await go('대회', '생성', { 이름: 'x' })), /권한/);
  await go('대회', '생성', { 이름: '개막전', 상금: 100 }, { admin: true });
  const join = calls.at(-1).payload.components[0].components[0].data.custom_id;
  await go(null, null, {}, { button: join });
  assert.match(text(await go(null, null, {}, { button: join })), /이미 참가/);
  await go(null, null, {}, { button: join, user: 'u2' });
  assert.ok(isPng(await go('대회', '시작', {}, { admin: true })));
  assert.match(title(await go('대회', '결과', { 경기: '0-0', 왼쪽점수: 3, 오른쪽점수: 1 }, { admin: true })), /우승/);

  const poll = await go('투표', null, { 주제: '저녁', 항목: '밥, 면' });
  const v = poll.payload.components[0].components[0].data.custom_id;
  assert.match(text(await go(null, null, {}, { button: v })), /1명 참여/);
  assert.match(text(await go(null, null, {}, { button: v.replace(/0$/, 'end'), user: 'u2' })), /권한/);
  assert.match(text(await go('노래', '재생', { 검색: 'x' })), /음성 채널/);
  assert.ok(buttons.music);
});

const { CATEGORIES, ITEMS } = await import('../src/panel/schema.js');
const { DEFAULTS, settings } = await import('../src/settings.js');

test('설정: 모든 설정 키가 화면에 있고 기본값이 허용 범위 안이다', () => {
  assert.deepEqual([...ITEMS.keys()].sort(), Object.keys(DEFAULTS).filter((k) => k !== 'locks').sort());
  for (const x of ITEMS.values()) if (x.type === 'number') assert.ok(DEFAULTS[x.key] >= x.min && DEFAULTS[x.key] <= x.max, x.key);
});

test('설정 화면: 모든 분야와 항목이 열리고, 값이 실제 기능에 반영된다', async () => {
  const boss = { admin: true, user: 'boss' };
  const press = (button, extra) => go(null, null, {}, { ...boss, button, ...extra });
  assert.match(text(await go('설정')), /권한/);
  assert.match(text(await go(null, null, {}, { button: 'set:item', values: ['featRp'] })), /권한/);
  assert.match(title(await go('설정', null, {}, boss)), /^설정/);
  for (const cat of Object.keys(CATEGORIES)) assert.match(title(await press('set:cat', { values: [cat] })), /^설정/, cat);
  for (const x of ITEMS.values()) {
    const r = await press('set:item', { values: [x.key] });
    if (x.type === 'number') assert.equal(r.kind, 'modal');
    else assert.notEqual(title(r), '안내', x.key);
    if (x.type === 'toggle') await press('set:item', { values: [x.key] });
  }
  assert.deepEqual(settings('G'), DEFAULTS);

  assert.match(text(await press('set:num:daily', { fields: { value: '1,234' } })), /1,234/);
  assert.equal(rp.daily('G', 'new').amount, 1234);
  assert.match(text(await press('set:num:daily', { fields: { value: '-1' } })), /정수/);
  assert.match(text(await press('set:num:workMin', { fields: { value: '999' } })), /최대 보상보다/);
  assert.match(text(await press('set:item', { values: ['antiNuke'], user: 'other' })), /서버 주인만/);
  assert.match(text(await press('set:resetok:security', { user: 'other' })), /서버 주인만/);

  await press('set:item', { values: ['featRp'] });
  assert.match(text(await go('지갑')), /꺼져/);
  await press('set:item', { values: ['featRp'] });
  await press('set:item', { values: ['duel'] });
  assert.match(text(await go('결투', null, { 상대: { id: 'u2' } })), /결투를 쓸 수/);
  await press('set:resetok:rp');
  await press('set:resetok:economy');
  assert.deepEqual(settings('G'), DEFAULTS);
  assert.equal(db.prepare("SELECT json FROM settings WHERE guild = 'G'").get().json, '{}');
});

test('설정 화면: 무기 추가, 수정, 삭제', async () => {
  const press = (button, extra) => go(null, null, {}, { admin: true, user: 'boss', button, ...extra });
  const fields = { name: '검:개', a: '50', b: '7,000', starter: '아니오', descr: '설명' };
  assert.equal((await press('set:add:weapon')).kind, 'modal');
  await press('set:world:weapon:', { fields });
  const find = () => rp.weapons('G').find((w) => w.name === '검:개');
  assert.equal(find().price, 7000);
  assert.match(text(await press('set:world:weapon:', { fields })), /같은 이름/);
  assert.notEqual(title(await press('set:pick:weapon', { values: ['검:개'] })), '안내');
  assert.equal((await press('set:edit:weapon:검:개')).kind, 'modal');
  await press('set:world:weapon:검:개', { fields: { ...fields, a: '60' } });
  assert.equal(find().atk, 60);
  await press('set:del:weapon:검:개');
  assert.equal(find(), undefined);
});
