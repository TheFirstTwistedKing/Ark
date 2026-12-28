import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

process.env.ARK_DB = ':memory:';
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'ark-'));
const rp = await import('../src/rp/service.js');
const cup = await import('../src/contest/service.js');
const eco = await import('../src/econ/service.js');
const catalog = await import('../src/econ/catalog.js');
const hide = await import('../src/econ/hideout.js');
const { saveSettings } = await import('../src/settings.js');
const { Window, hasInvite, penalty } = await import('../src/security/rules.js');
const { Queue } = await import('../src/music/queue.js');
const { openStream, toTarget } = await import('../src/music/source.js');
const { buttons, commandJson, dispatch } = await import('../src/dispatch.js');
const { db } = await import('../src/db.js');
const { PermissionsBitField } = await import('discord.js');
after(() => db.close());

const make = (g, u, name = u) => rp.createCharacter(g, u, { name, weapon: '흑철 장검', location: '카엘리스칼레프' });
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
  assert.throws(() => rp.createCharacter('c', 'a', { name: 'x', weapon: '넥서스 장검', location: '카엘리스칼레프' }), /시작 무기/);
  assert.throws(() => rp.createCharacter('c', 'a', { name: 'x', weapon: '흑철 장검', location: '차원 협곡' }), /시작 지점/);
  make('c', 'a');
  assert.throws(() => make('c', 'a'), /이미/);
  assert.throws(() => rp.buy('c', 'a', '흑철 대검'), /잔액/);
  rp.changeBalance('c', 'a', 5000, 't');
  assert.equal(rp.buy('c', 'a', '흑철 대검').balance, 3500);
  assert.throws(() => rp.buy('c', 'a', '흑철 대검'), /이미/);
  assert.equal(rp.equip('c', 'a', '흑철 대검').atk, 18);
  assert.throws(() => rp.removeWorldItem('c', 'weapon', '흑철 대검'), /쓰는 캐릭터/);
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
    options: { getSubcommand: () => sub, getString: val, getInteger: val, getNumber: val, getBoolean: val, getUser: val, getAttachment: val, getChannel: val },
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
  assert.ok(isPng(await go('캐릭터', '생성', { 이름: '레비', 무기: '흑철 장검', 시작지점: '카엘리스칼레프' })));
  await go('캐릭터', '생성', { 이름: '노아', 무기: '아케디아 권총', 시작지점: '카엘리스칼레프' }, { user: 'u2' });
  assert.ok(isPng(await go('캐릭터', '보기')));
  for (const n of ['사냥', '출석', '일하기', '지갑', '부자순위', '백과', '도움말']) assert.notEqual(title(await go(n)), '안내', n);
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

test('세계관 자료가 디스코드와 편집 화면의 한도를 지킨다', async () => {
  const { readFileSync } = await import('node:fs');
  const load = (f) => JSON.parse(readFileSync(new URL(`../src/rp/${f}.json`, import.meta.url), 'utf8'));
  const { weapons, locations } = load('world');
  for (const rows of [weapons, locations]) {
    assert.ok(rows.length <= 25 && rows.some((r) => r.starter));
    assert.equal(new Set(rows.map((r) => r.name)).size, rows.length);
    for (const r of rows) assert.ok(r.name.length <= 24 && r.descr.length <= 150, r.name);
  }
  const lore = load('lore');
  assert.equal(new Set(lore.map((x) => x.name)).size, lore.length);
  for (const x of lore) {
    const r = await go('백과', null, { 항목: x.name });
    assert.equal(title(r), x.name);
    assert.equal(text(r), x.text);
  }
  const index = (await go('백과')).payload.embeds[0].data.fields;
  assert.equal(index.flatMap((f) => f.value.split(', ')).length, lore.length);
  assert.match(text(await go('백과', null, { 항목: '없는것' })), /없는 항목/);
});

test('장 등급과 암형체 등급은 양 끝을 벗어나지 않는다', () => {
  assert.deepEqual([1, 2, 3, 27, 999].map(rp.rankOf), ['10장', '10장', '9장', '신장', '신장']);
  const foe = (danger) => rp.foeOf({ name: 'x', danger });
  assert.deepEqual([0, 11, 99, 1000].map(foe), ['암형체 Talc', '암형체 Gypsum', '암형체 Nexus', '암형체 Nexus']);
  assert.equal(rp.foeOf({ name: '차원 협곡', danger: 1 }), '에코');
});

test('종족: 비우면 인간이고 수정할 수 있다', () => {
  assert.equal(make('race', 'a').race, '인간');
  assert.equal(rp.editCharacter('race', 'a', { race: '반암형인' }).race, '반암형인');
});

test('라시안컷 불러오기: 쓰는 항목과 직접 만든 항목은 남기고 나머지 임시 항목만 지운다', async () => {
  const g = 'G2';
  const old = (name, starter) => rp.saveWeapon(g, { name, atk: 8, price: 0, starter, descr: '' });
  old('녹슨 검', true); old('사냥용 활', true); old('강화 석궁', false); old('우리 서버 검', false);
  rp.saveLocation(g, { name: '기관실', danger: 10, reward: 1, starter: true, descr: '' });
  rp.saveLocation(g, { name: '심연 격벽', danger: 48, reward: 1, starter: false, descr: '' });
  rp.createCharacter(g, 'a', { name: 'a', weapon: '녹슨 검', location: '기관실' });
  db.prepare('INSERT INTO inventory VALUES (?,?,?)').run(g, 'a', '강화 석궁');
  const r = rp.importWorld(g);
  assert.deepEqual([r.removed, r.kept], [2, ['녹슨 검', '강화 석궁', '기관실']]);
  const names = rp.weapons(g).map((w) => w.name);
  assert.ok(names.includes('우리 서버 검') && names.includes('흑철 장검') && !names.includes('사냥용 활'));
  assert.equal(rp.weapons(g).find((w) => w.name === '녹슨 검').starter, 0);
  assert.equal(rp.character(g, 'a').atk, 8);
  assert.deepEqual(rp.importWorld(g).added, 0);
  const press = (button) => go(null, null, {}, { admin: true, user: 'boss', button });
  assert.match(title(await press('set:lore')), /불러올까요/);
  assert.match(text(await press('set:loreok')), /추가 0개/);
});

test('조사는 받침에 맞춰 붙는다', async () => {
  const { josa } = await import('../src/lib/util.js');
  const cases = [
    ['베일', '을', '베일을'], ['노아', '을', '노아를'], ['카엘리스칼레프', '을', '카엘리스칼레프를'], ['권총', '이', '권총이'], ['지역', '은', '지역은'], ['무기', '은', '무기는'],
    ['흑철 장검', '으로', '흑철 장검으로'], ['넥서스 단칼', '으로', '넥서스 단칼로'], ['망치', '으로', '망치로'],
    ['3', '을', '3을'], ['2', '을', '2를'], ['8', '으로', '8로'], ['Noa', '이', 'Noa가'], ['Kevin', '이', 'Kevin이'],
    ['횟수 (10초)', '은', '횟수 (10초)는'], ['베일\\*', '을', '베일\\*을'], ['베일'.normalize('NFD'), '을', `${'베일'.normalize('NFD')}을`], ['★', '을', '★을(를)'],
  ];
  for (const [word, kind, want] of cases) assert.equal(josa(word, kind), want);
});

test('직업: 경력 조건, 보수 배율, 승진, 이직', () => {
  const g = 'job';
  assert.throws(() => eco.chooseJob(g, 'a', '공방 직공'), /경력 10회/);
  eco.chooseJob(g, 'a', '전령');
  const pays = [];
  for (let n = 0; n < 11; n++) pays.push(eco.work(g, 'a', 1e12 + n * 3600_000, () => 0));
  assert.equal(pays[0].amount, 132); // 최소 120의 110%
  assert.deepEqual([pays[8].promoted, pays[9].promoted], [null, '정식']);
  assert.equal(pays[10].amount, 145); // 정식은 10% 더 받는다
  eco.chooseJob(g, 'a', '공방 직공');
  assert.deepEqual([eco.employment(g, 'a').rank, eco.employment(g, 'a').career], [0, 11]);
  eco.quitJob(g, 'a');
  assert.throws(() => eco.quitJob(g, 'a'), /직업이 없/);
  assert.equal(eco.employment(g, 'a').career, 11);
});

test('의뢰: 성공하면 보수, 실패하면 0, 어느 쪽이든 대기 시간이 걸린다', () => {
  const now = Date.now();
  const list = eco.errands('er', 'a', now);
  assert.deepEqual(list.map((e) => e.pay), [330, 660, 1320]);
  assert.equal(eco.runErrand('er', 'a', list[2], now, () => 0).balance, 2320);
  assert.throws(() => eco.runErrand('er', 'a', list[2], now + 1), /준비/);
  assert.throws(() => eco.errands('er', 'a', now + 1), /준비/);
  assert.equal(eco.runErrand('er', 'a', list[2], now + 30 * 60_000, () => 0.99).balance, 2320);
});

test('도구: 대기 시간 제거, 하루 한도, 사냥 강화는 한 번만', () => {
  const g = 'item';
  const now = Date.parse('2026-01-01T03:00:00Z');
  make(g, 'a');
  rp.changeBalance(g, 'a', 100_000, 't');
  assert.throws(() => eco.useItem(g, 'a', '에그 워터', now), /가방에 없는/);
  eco.buyItem(g, 'a', '에그 워터', 5);
  assert.throws(() => eco.useItem(g, 'a', '에그 워터', now), /쓸 필요가/);
  assert.equal(eco.bag(g, 'a')[0].n, 5);
  for (let n = 0; n < 3; n++) { eco.work(g, 'a', now); eco.useItem(g, 'a', '에그 워터', now); }
  eco.work(g, 'a', now);
  assert.throws(() => eco.useItem(g, 'a', '에그 워터', now), /하루에 3번/);
  eco.work(g, 'a', now + 86_400_000);
  assert.equal(eco.useItem(g, 'a', '에그 워터', now + 86_400_000).left, 2);
  eco.buyItem(g, 'a', '신체 강화 샘플', 2);
  eco.useItem(g, 'a', '신체 강화 샘플', now);
  assert.throws(() => eco.useItem(g, 'a', '신체 강화 샘플', now), /이미 효과/);
  const base = rp.huntChance(rp.character(g, 'a').power, 8);
  assert.ok(Math.abs(rp.hunt(g, 'a', now, () => 0.99).chance - base - 0.2) < 1e-9);
  assert.ok(Math.abs(rp.hunt(g, 'a', now + 1e6, () => 0.99).chance - base) < 1e-9);
});

test('무기 판매: 반값, 든 무기와 시작 무기는 못 판다', () => {
  make('sell', 'a');
  rp.changeBalance('sell', 'a', 5000, 't');
  rp.buy('sell', 'a', '흑철 대검');
  assert.equal(rp.sell('sell', 'a', '흑철 대검').amount, 1250);
  assert.throws(() => rp.sell('sell', 'a', '흑철 대검'), /가지고 있지 않/);
  assert.throws(() => rp.sell('sell', 'a', '흑철 장검'), /들고 있는/);
});

test('주식: 매매가 장부와 맞고, 실패한 거래는 아무것도 바꾸지 않는다', () => {
  const g = 'st';
  const now = 1e12;
  const name = '마그마 워크';
  rp.changeBalance(g, 'a', 99_000, 't');
  const { price } = eco.market(g, now).find((x) => x.name === name);
  assert.equal(eco.priceHistory(g, name).length, 24);
  const b = eco.buyStock(g, 'a', name, 100, now);
  assert.equal(b.total, price * 100 + Math.ceil(price * 100 / 100));
  assert.equal(b.balance, 100_000 - b.total);
  assert.throws(() => eco.buyStock(g, 'a', name, 9_901, now), /10,000주까지/);
  assert.throws(() => eco.buyStock(g, 'a', name, 9_000, now), /잔액/);
  assert.throws(() => eco.sellStock(g, 'a', name, 101, now), /100주만/);
  assert.throws(() => eco.sellStock(g, 'a', name, -1, now), /1 이상/);
  assert.equal(rp.wallet(g, 'a').balance, b.balance);
  const s1 = eco.sellStock(g, 'a', name, 33, now);
  const s2 = eco.sellStock(g, 'a', name, 67, now);
  assert.equal(s1.profit + s2.profit, rp.wallet(g, 'a').balance - 100_000);
  assert.deepEqual(eco.portfolio(g, 'a', now), []);
  // 실패한 매매가 새 시세를 되돌리면 가격을 다시 뽑을 수 있게 된다
  assert.throws(() => eco.sellStock(g, 'a', name, 1, now + 600_000), /0주만/);
  assert.equal(eco.priceHistory(g, name).length, 25);
  eco.market(g, now + 1e12); // 오래 쉬어도 한도 안에서 따라잡는다
  assert.equal(eco.priceHistory(g, name).length, 48);
});

test('주가는 범위 안에 머문다', () => {
  for (const s of catalog.list('range', 'stocks')) {
    let p = s.base;
    for (let n = 0; n < 20_000; n++) {
      p = eco.nextPrice(s, p).price;
      assert.ok(p >= s.base / 10 && p <= s.base * 10);
    }
  }
});

test('가게: 개업, 정산, 확장, 평가, 폐업', () => {
  const g = 'biz';
  const now = 1e12;
  const H = 3600_000;
  assert.throws(() => eco.openShop(g, 'a', '식당', '달빛', now), /잔액/);
  rp.changeBalance(g, 'a', 49_000, 't');
  const s = eco.openShop(g, 'a', '식당', '달빛', now);
  assert.deepEqual([s.stars, s.rate, s.pending], [3, 60, 0]);
  assert.throws(() => eco.openShop(g, 'a', '공방', '둘', now), /하나/);
  assert.throws(() => eco.settleShop(g, 'a', now + H / 2), /한 시간/);
  assert.equal(eco.settleShop(g, 'a', now + 100 * H, () => 0.5).amount, 720);
  assert.throws(() => eco.settleShop(g, 'a', now + 100 * H), /한 시간/);
  assert.throws(() => eco.reviewShop(g, 'a', 'a', 5), /자기 가게/);
  assert.throws(() => eco.reviewShop(g, 'a', 'b', 5), /그 사람은/);
  eco.reviewShop(g, 'b', 'a', 1);
  assert.equal(eco.reviewShop(g, 'b', 'a', 5).reviews, 1);
  assert.equal(eco.reviewShop(g, 'c', 'a', 5, now + 100 * H).stars, 4);
  const up = eco.upgradeShop(g, 'a', now + 101 * H);
  assert.deepEqual([up.shop.level, up.settled, up.shop.rate], [2, 69, 138]);
  const c = eco.closeShop(g, 'a', now + 101 * H);
  assert.equal(c.amount, 3000);
  assert.equal(rp.wallet(g, 'a').balance, 50_000 - 5000 + 720 + 69 - 5000 + 3000);
  assert.throws(() => eco.shop(g, 'a'), /가게가 없/);
});

test('명령 흐름: 직업, 의뢰, 상점, 주식, 가게', async () => {
  const o = { user: 'econ' };
  const ok = async (...a) => { const r = await go(...a); assert.notEqual(title(r), '안내', `${a[0]} ${a[1]}: ${text(r)}`); return r; };
  await go('경제관리', null, { 작업: '지급', 유저: { id: 'econ' }, 금액: 100_000 }, { admin: true });
  for (const s of ['목록', '정보']) await ok('직업', s, {}, o);
  await ok('직업', '선택', { 직업: '광부' }, o);
  await ok('일하기', null, {}, o);
  const ask = await ok('의뢰', null, {}, o);
  const id = ask.payload.components[0].components[2].data.custom_id;
  assert.match(text(await go(null, null, {}, { button: id })), /받은 사람만/);
  assert.match(title(await ok(null, null, {}, { ...o, button: id })), /성공|실패/);
  assert.match(title(await go(null, null, {}, { ...o, button: id })), /만료/);
  assert.equal((await ok('상점', '목록', {}, o)).payload.embeds.length, 2);
  await ok('상점', '구매', { 상품: '에그 워터', 개수: 2 }, o);
  assert.match(text(await ok('가방', null, {}, o)), /에그 워터/);
  await ok('사용', null, { 도구: '에그 워터' }, o);
  await ok('주식', '시세', {}, o);
  assert.ok((await ok('주식', '차트', { 종목: '스타 프로텍션' }, o)).payload.files.length);
  await ok('주식', '보유', {}, o);
  await ok('주식', '구매', { 종목: '스타 프로텍션', 수량: 3 }, o);
  assert.match(text(await ok('주식', '보유', {}, o)), /3주/);
  await ok('주식', '판매', { 종목: '스타 프로텍션', 수량: 3 }, o);
  await ok('가게', '업종', {}, o);
  await ok('가게', '열기', { 업종: '식당', 이름: '달빛' }, o);
  for (const s of ['현황', '순위']) await ok('가게', s, {}, o);
  await ok('가게', '평가', { 유저: { id: 'econ' }, 별점: 4.5 });
  await ok('가게', '확장', {}, o);
  assert.match(text(await go('가게', '정산', {}, o)), /한 시간/);
  const close = await ok('가게', '폐업', {}, o);
  await ok(null, null, {}, { ...o, button: close.payload.components[0].components[0].data.custom_id });
  await ok('직업', '그만두기', {}, o);
  const press = (item) => go(null, null, {}, { admin: true, user: 'boss', button: 'set:item', values: [item] });
  await press('stock'); await press('biz');
  assert.match(text(await go('주식', '시세', {}, o)), /주식을 쓸 수/);
  assert.match(text(await go('가게', '순위', {}, o)), /가게를 쓸 수/);
  await press('stock'); await press('biz');
});

test('거주지: 마련, 건설, 휴식, 수입, 이사, 처분', () => {
  const g = 'home';
  const H = 3600_000;
  const now = Date.parse('2026-01-01T03:00:00Z');
  assert.throws(() => hide.hideout(g, 'a'), /거주지가 없/);
  assert.throws(() => hide.moveIn(g, 'a', '천공월아 제3 주거지', now), /잔액/);
  rp.changeBalance(g, 'a', 199_000, 't');
  assert.equal(hide.moveIn(g, 'a', '천공월아 제3 주거지', now).balance, 196_000);
  assert.throws(() => hide.moveIn(g, 'a', '천공월아 제3 주거지', now), /지금 살고/);
  assert.throws(() => hide.visit(g, 'a'), /없거나 숨겨져/);
  assert.throws(() => hide.visit(g, 'nobody'), /없거나 숨겨져/);
  hide.decorate(g, 'a', { name: '달집', open: 1 });
  assert.equal(hide.visit(g, 'a').name, '달집');

  assert.throws(() => hide.collect(g, 'a', now), /나는 시설이 없/);
  hide.build(g, 'a', '소프트펌킨 텃밭', now);
  assert.equal(hide.build(g, 'a', '소프트펌킨 텃밭', now).cost, 8000);
  hide.build(g, 'a', '작업대', now);
  assert.throws(() => hide.build(g, 'a', '침실', now), /2칸이 모두/);
  assert.equal(hide.collect(g, 'a', now + 100 * H).amount, 15 * 2 * 24);
  assert.throws(() => hide.collect(g, 'a', now + 100 * H), /아직/);
  assert.equal(eco.work(g, 'a', now, () => 0).amount, 132); // 120의 110%

  assert.equal(hide.rest(g, 'a', now + 1).left, 0);
  eco.work(g, 'a', now + 2);
  assert.throws(() => hide.rest(g, 'a', now + 3), /더 쉴 수 없/);
  assert.throws(() => hide.rest(g, 'a', now + 24 * H), /쉴 필요/);
  assert.equal(hide.hideout(g, 'a', now + 24 * H).rests, 1);

  const before = rp.wallet(g, 'a').balance;
  const t = now + 100 * H;
  const moved = hide.moveIn(g, 'a', '프로즌 포레스트 산장', t);
  assert.deepEqual([moved.back, moved.balance, moved.hideout.name, moved.hideout.rooms.length], [2800, before - 28_000 + 2800, '달집', 2]);
  hide.build(g, 'a', '침실', t);
  assert.equal(hide.hideout(g, 'a', t).rests, 2);
  assert.throws(() => hide.moveIn(g, 'a', '천공월아 제3 주거지', t), /철거/);
  assert.equal(hide.demolish(g, 'a', '침실', t).back, 2100);
  assert.equal(hide.leave(g, 'a', t).amount, 30_800);
  assert.throws(() => hide.hideout(g, 'a'), /거주지가 없/);
});

test('거주지: 시설 효과가 사냥과 의뢰에 붙고, 기능을 끄면 사라진다', () => {
  const g = 'room';
  const now = Date.now();
  make(g, 'a');
  rp.changeBalance(g, 'a', 999_000, 't');
  const plain = rp.hunt(g, 'a', now, () => 0.99);
  const odds = eco.errands(g, 'a', now)[1].chance;
  hide.moveIn(g, 'a', '차원의 틈 은둔처', now);
  for (const r of ['무기고', '훈련장', '정보판']) hide.build(g, 'a', r, now);
  const boosted = rp.hunt(g, 'a', now + 1e6, () => 0.99);
  assert.ok(Math.abs(boosted.chance - plain.chance - 0.03) < 1e-9);
  assert.equal(eco.errands(g, 'a', now)[1].chance, odds + 3);
  assert.equal(rp.hunt(g, 'a', now + 2e6, () => 0).xp, Math.round(18 * 1.1));
  saveSettings(g, { hideout: false });
  assert.equal(eco.errands(g, 'a', now)[1].chance, odds);
  assert.throws(() => hide.hideout(g, 'a'), /쓸 수 없/);
});

test('이름이 바뀐 명령어는 꺼 둔 채로 이어진다', () => {
  db.prepare("INSERT INTO settings VALUES ('renamed', ?)").run(JSON.stringify({ offCommands: ['주식', '부동산', '은신처'] }));
  assert.deepEqual(settings('renamed').offCommands, ['주식', '거주지']);
});

test('v1.4.0의 부동산은 한 번만 환불된다', () => {
  db.exec('CREATE TABLE estates (guild TEXT, user TEXT, name TEXT, qty INTEGER, at INTEGER, PRIMARY KEY (guild, user, name))');
  db.exec(`INSERT INTO estates VALUES ('old','a','스텔마레 해안 저택',2,0),('old','b','스텔마레 해안 저택',1,0),('old','a','우리 집',1,0)`);
  db.prepare("INSERT INTO catalog VALUES ('old','estates','우리 집',?)").run(JSON.stringify({ name: '우리 집', price: 300, rent: 1, units: 2, descr: '집' }));
  db.exec("INSERT INTO catalog VALUES ('old','estates','천공월아 제1 주거지','null')");
  hide.convertEstates();
  hide.convertEstates();
  assert.deepEqual([rp.wallet('old', 'a').balance, rp.wallet('old', 'b').balance], [1000 + 160_000 + 300, 1000 + 80_000]);
  assert.deepEqual(catalog.find('old', 'hideouts', '우리 집'), { name: '우리 집', price: 300, slots: 3, descr: '집' });
  assert.equal(catalog.list('old', 'hideouts').length, catalog.list('untouched', 'hideouts').length + 1);
});

test('경제 항목: 이름을 바꾸면 가진 것이 따라가고, 지우면 돌려주고, 초기화하면 돌아온다', () => {
  const g = 'cat';
  const now = 1e12;
  rp.changeBalance(g, 'a', 999_000, 't');
  const rename = (kind, from, to) => catalog.save(g, kind, from, { ...catalog.pick(g, kind, from), name: to });
  eco.chooseJob(g, 'a', '전령'); rename('jobs', '전령', '집배원');
  assert.equal(eco.employment(g, 'a').job.name, '집배원');
  eco.buyItem(g, 'a', '에그 워터', 2); rename('items', '에그 워터', '물');
  assert.equal(eco.bag(g, 'a')[0].name, '물');
  eco.buyStock(g, 'a', '마그마 워크', 5, now); rename('stocks', '마그마 워크', '새 회사');
  assert.equal(eco.portfolio(g, 'a', now)[0].qty, 5);
  eco.openShop(g, 'a', '식당', '달빛', now); rename('shops', '식당', '포차');
  assert.equal(eco.shop(g, 'a', now).info.name, '포차');
  hide.moveIn(g, 'a', '천공월아 제3 주거지', now); rename('hideouts', '천공월아 제3 주거지', '오두막');
  hide.build(g, 'a', '침실', now); rename('rooms', '침실', '다락방');
  assert.deepEqual([hide.hideout(g, 'a', now).info.name, hide.hideout(g, 'a', now).rooms[0].name], ['오두막', '다락방']);
  assert.throws(() => rename('jobs', '광부', '용병'), /같은 이름/);

  const gain = (fn) => { const b = rp.wallet(g, 'a').balance; fn(); return rp.wallet(g, 'a').balance - b; };
  assert.equal(gain(() => eco.removeEntry(g, 'items', '물', now)), 800);
  const price = eco.market(g, now).find((x) => x.name === '새 회사').price;
  assert.equal(gain(() => eco.removeEntry(g, 'stocks', '새 회사', now)), price * 5);
  assert.equal(gain(() => eco.removeEntry(g, 'shops', '포차', now)), 5000);
  assert.equal(gain(() => eco.removeEntry(g, 'rooms', '다락방', now)), 3000);
  hide.build(g, 'a', '작업대', now);
  assert.equal(gain(() => eco.resetEntries(g, 'hideouts', now)), 8000);
  eco.removeEntry(g, 'jobs', '집배원', now);
  assert.equal(eco.employment(g, 'a').job, null);
  assert.throws(() => eco.shop(g, 'a'), /가게가 없/);
  for (const e of catalog.list(g, 'errands').slice(1)) eco.removeEntry(g, 'errands', e.name);
  assert.throws(() => eco.removeEntry(g, 'errands', catalog.list(g, 'errands')[0].name), /최소 한 개/);
  for (const kind of Object.keys(catalog.KINDS)) {
    eco.resetEntries(g, kind, now);
    assert.deepEqual(catalog.list(g, kind), catalog.list('untouched', kind), kind);
  }
});

test('설정 화면: 경제 항목을 모두 추가, 수정, 삭제할 수 있다', async () => {
  const press = (button, extra) => go(null, null, {}, { admin: true, user: 'boss', button, ...extra });
  const samples = {
    jobs: { name: '화가', pay: '80~120', career: '3, 5', descr: '그린다', line: '한 점 그렸습니다.' },
    errands: { name: '극악', chance: '5', pay: '20.5', titles: '하나\n둘' },
    items: { name: '부적', price: '1,000', effect: '사냥성공률', value: '30', descr: '행운' },
    stocks: { name: '우리 회사', base: '300', sigma: '2.5', descr: '설명', news: '좋음\n나쁨' },
    shops: { name: '카페', price: '700', rate: '9', descr: '커피', news: '좋음\n나쁨' },
    hideouts: { name: '집:하나', price: '100', slots: '2', descr: '설명' },
    rooms: { name: '주방', price: '100', effect: '시간당 수입', value: '7', descr: '설명' },
  };
  assert.deepEqual(Object.keys(samples).sort(), Object.keys(catalog.KINDS).sort());
  for (const [kind, fields] of Object.entries(samples)) {
    // 고치지 않고 저장하면 그대로여야 한다
    for (const x of catalog.list('G', kind)) assert.deepEqual({ value: 0, ...x }, { value: 0, ...catalog.parse(kind, (id) => (id === 'name' ? x.name : catalog.KINDS[kind].fields.find((f) => f.id === id).show(x))) });
    assert.equal((await press(`set:cadd:${kind}`)).kind, 'modal');
    assert.match(text(await press(`set:csave:${kind}:`, { fields })), /저장/, kind);
    assert.match(text(await press(`set:csave:${kind}:`, { fields })), /같은 이름|5개까지|저장/);
    assert.notEqual(title(await press(`set:cpick:${kind}`, { values: [fields.name] })), '안내');
    assert.equal((await press(`set:cedit:${kind}:${fields.name}`)).kind, 'modal');
    assert.match(text(await press(`set:csave:${kind}:${fields.name}`, { fields: { ...fields, name: '새 이름' } })), /저장/);
    assert.match(text(await press(`set:cdel:${kind}:새 이름`)), /삭제할까요/);
    assert.match(text(await press(`set:cdelok:${kind}:새 이름`)), /삭제/);
    assert.match(title(await press(`set:creset:${kind}`)), /되돌릴까요/);
    assert.match(text(await press(`set:cresetok:${kind}`)), /되돌렸/);
    assert.deepEqual(catalog.list('G', kind), catalog.list('untouched', kind));
  }
  const bad = async (kind, patch, re) => assert.match(text(await press(`set:csave:${kind}:`, { fields: { ...samples[kind], ...patch } })), re);
  await bad('jobs', { pay: '200~100' }, /작은 값/);
  await bad('jobs', { pay: '-5' }, /정수/);
  await bad('items', { effect: '폭발' }, /효과는/);
  await bad('items', { value: '500' }, /1에서 100/);
  await bad('items', { name: '흑철 장검' }, /무기가 있/);
  await bad('stocks', { sigma: '2.55' }, /소수점/);
  await bad('stocks', { news: '한 줄' }, /두 줄/);
  await bad('hideouts', { slots: '9' }, /칸 수/);
  await bad('rooms', { effect: '사냥성공률', value: '51' }, /1에서 50/);
  assert.match(text(await go(null, null, {}, { button: 'set:cdelok:jobs:광부' })), /권한/);
});

test('설정 화면: 명령어 끄기와 직급 이름', async () => {
  const press = (button, extra) => go(null, null, {}, { admin: true, user: 'boss', button, ...extra });
  await press('set:choose:offCommands', { values: ['지갑', '거주지'] });
  assert.match(text(await go('지갑')), /꺼져/);
  assert.match(text(await go('거주지', '목록')), /꺼져/);
  assert.notEqual(title(await go('출석', null, {}, { user: 'zz' })), '안내');
  await press('set:choose:offCommands', { values: [] });
  await press('set:num:jobRanks', { fields: { value: '새싹, 나무' } });
  assert.deepEqual(settings('G').jobRanks, ['새싹', '나무']);
  assert.match(text(await press('set:num:jobRanks', { fields: { value: ' , ' } })), /쉼표/);
  await press('set:resetok:job');
  assert.deepEqual(settings('G'), DEFAULTS);
  const { ECON_COMMANDS } = await import('../src/panel/schema.js');
  const names = commandJson().map((c) => c.name);
  for (const n of ECON_COMMANDS) assert.ok(names.includes(n), n);
});

test('명령 흐름: 거주지', async () => {
  const o = { user: 'home' };
  const ok = async (sub, opts = {}, who = o) => { const r = await go('거주지', sub, opts, who); assert.notEqual(title(r), '안내', `${sub}: ${text(r)}`); return r; };
  await go('경제관리', null, { 작업: '지급', 유저: { id: 'home' }, 금액: 50_000 }, { admin: true });
  assert.match(text(await go('거주지', '보기', {}, o)), /거주지가 없/);
  await ok('목록'); await ok('시설');
  assert.ok((await ok('마련', { 장소: '천공월아 제1 주거지' })).payload.files.length);
  await ok('건설', { 시설: '침실' }); await ok('건설', { 시설: '소프트펌킨 텃밭' });
  assert.ok((await ok('보기')).payload.files.length);
  assert.match(text(await go('거주지', '보기', { 유저: { id: 'home' } })), /숨겨져/);
  assert.match(text(await go('거주지', '꾸미기', {}, o)), /하나 이상/);
  await ok('꾸미기', { 이름: '달집', 소개: '조용한 곳', 공개: true });
  assert.ok((await ok('보기', { 유저: { id: 'home' } }, {})).payload.files.length);
  await ok('꾸미기', { 공개: false });
  assert.match(text(await go('거주지', '보기', { 유저: { id: 'home' } })), /숨겨져/);
  assert.match(text(await go('거주지', '휴식', {}, o)), /쉴 필요/);
  await go('일하기', null, {}, o); await ok('휴식'); await go('일하기', null, {}, o);
  assert.match(text(await go('거주지', '수입', {}, o)), /아직/);
  await ok('철거', { 시설: '침실' });
  const ask = await ok('처분');
  assert.match(title(await go(null, null, {}, { ...o, button: ask.payload.components[0].components[0].data.custom_id })), /떠났/);
});

test('모든 목록이 가득 차도 답장이 디스코드 글자 수를 넘지 않는다', async () => {
  const long = (n, len) => `${n}`.padEnd(len, '가');
  const { stocks, shops } = { stocks: { base: 1e6, sigma: 0.2 }, shops: { price: 1e9, rate: 1e7 } };
  const common = { descr: long('', 100), up: long('', 100), down: long('', 100) };
  const full = {
    jobs: { ...common, pay: [9999, 10000], career: 99999, errand: 100, line: long('', 150) }, items: { ...common, price: 1e9, effect: 'xp', value: 1e6 },
    stocks: { ...common, ...stocks }, shops: { ...common, ...shops }, hideouts: { ...common, price: 1e9, slots: 8 }, rooms: { ...common, price: 1e9, effect: 'income', value: 1e7 },
  };
  for (const [kind, x] of Object.entries(full)) for (let n = 0; catalog.list('G', kind).length < 20; n++) catalog.save('G', kind, null, { ...x, name: long(n, 24) });
  for (let n = 0; n < 11; n++) rp.saveWeapon('G', { name: long(n, 24), atk: 1000, price: 1e9, starter: false, descr: long('', 150) });
  const size = (c) => c.payload.embeds.reduce((sum, e) => { const j = e.toJSON(); return sum + j.title.length + (j.description?.length ?? 0) + (j.fields ?? []).reduce((a, f) => a + f.name.length + f.value.length, 0); }, 0);
  for (const [n, s, o] of [['상점', '목록'], ['상점', '목록', { 종류: '무기' }], ['직업', '목록'], ['주식', '시세'], ['가게', '업종'], ['거주지', '목록'], ['거주지', '시설']]) {
    const r = await go(n, s, o);
    assert.notEqual(title(r), '안내');
    assert.ok(size(r) <= 6000, `${n} ${size(r)}`);
    for (const e of r.payload.embeds) assert.ok(e.data.description.length < 4096, `${n} 잘림`);
  }
  for (const cat of Object.keys(CATEGORIES)) {
    const r = await go(null, null, {}, { admin: true, user: 'boss', button: 'set:cat', values: [cat] });
    assert.ok(size(r) < 4000, `${cat} ${size(r)}`);
  }
  for (const kind of Object.keys(full)) eco.resetEntries('G', kind);
});
