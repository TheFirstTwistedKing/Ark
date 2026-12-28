import { all, get, run, tx } from '../db.js';
import { settings } from '../settings.js';
import { UserError, clamp, dayKey } from '../lib/util.js';
import * as rp from '../rp/service.js';
import * as catalog from './catalog.js';
import { bonus, rooms } from './rooms.js';

const HOUR = 3_600_000;
const check = (guild) => { if (!settings(guild).hideout) throw new UserError('이 서버에서는 거주지를 쓸 수 없습니다.'); };
const row = (guild, user) => get('SELECT * FROM hideouts WHERE guild = ? AND user = ?', guild, user);
const refundOf = (guild, spent) => Math.floor((spent * settings(guild).hideoutRefund) / 100);

function read(guild, user, now) {
  const r = row(guild, user);
  if (!r) return null;
  const s = settings(guild);
  const built = rooms(guild, user);
  const info = catalog.find(guild, 'hideouts', r.kind) ?? { name: r.kind, price: 0, slots: 0, descr: '' };
  const hourly = Math.round((bonus(guild, user, 'income') * s.hideoutIncome) / 100);
  const today = dayKey(now);
  return {
    ...r, info, rooms: built,
    slots: Math.max(info.slots, built.length), // 관리자가 칸을 줄여도 이미 지은 시설은 남는다
    hourly, pending: Math.floor(hourly * clamp((now - r.at) / HOUR, 0, s.hideoutHours)),
    rests: Math.max(s.hideoutRests + bonus(guild, user, 'rest') - (r.rest_day === today ? r.rested : 0), 0),
    refund: refundOf(guild, r.spent + built.reduce((n, x) => n + x.spent, 0)),
  };
}

export function hideout(guild, user, now = Date.now()) {
  check(guild);
  const h = read(guild, user, now);
  if (!h) throw new UserError('거주지가 없습니다. `/거주지 목록`에서 골라 보세요.');
  return h;
}

/** 남의 거주지는 주인이 공개했을 때만 보인다. 없는 것과 숨긴 것을 구별해 주지 않는다. */
export function visit(guild, user, now = Date.now()) {
  check(guild);
  const h = read(guild, user, now);
  if (!h?.open) throw new UserError('거주지를 찾지 못했습니다. 없거나 숨겨져 있습니다.');
  return h;
}

/** 시설이 바뀌기 전에 그때까지의 수입을 먼저 준다. */
function settle(guild, user, now) {
  const h = read(guild, user, now);
  if (h.pending) rp.changeBalance(guild, user, h.pending, `거주지 수입: ${h.name}`);
  run('UPDATE hideouts SET at = ? WHERE guild = ? AND user = ?', now, guild, user);
  return h.pending;
}

/** 거주지가 이미 있으면 이사한다. 옛집 값의 일부를 돌려받고 이름, 사진, 시설은 가져간다. */
export function moveIn(guild, user, kind, now = Date.now()) {
  check(guild);
  return tx(() => {
    const info = catalog.pick(guild, 'hideouts', kind);
    const old = row(guild, user);
    if (!old) {
      const balance = rp.changeBalance(guild, user, -info.price, `거주지 마련: ${kind}`);
      run('INSERT INTO hideouts (guild, user, kind, name, at, spent) VALUES (?,?,?,?,?,?)', guild, user, kind, kind, now, info.price);
      return { from: null, back: 0, balance, hideout: read(guild, user, now) };
    }
    if (old.kind === kind) throw new UserError('지금 살고 있는 곳입니다.');
    const built = rooms(guild, user).length;
    if (built > info.slots) throw new UserError(`시설이 ${built}개라 ${info.slots}칸짜리 거주지로 옮길 수 없습니다. 먼저 \`/거주지 철거\`로 줄여 주세요.`);
    settle(guild, user, now);
    const back = refundOf(guild, old.spent);
    const balance = rp.changeBalance(guild, user, back - info.price, `거주지 이사: ${kind}`);
    run('UPDATE hideouts SET kind = ?, name = ?, spent = ? WHERE guild = ? AND user = ?', kind, old.name === old.kind ? kind : old.name, info.price, guild, user);
    return { from: old.kind, back, balance, hideout: read(guild, user, now) };
  });
}

export function decorate(guild, user, patch) {
  hideout(guild, user);
  for (const key of ['name', 'bio', 'photo', 'open']) {
    if (patch[key] != null) run(`UPDATE hideouts SET ${key} = ? WHERE guild = ? AND user = ?`, patch[key], guild, user);
  }
  return hideout(guild, user);
}

export const roomCost = (room, level) => room.price * level;

/** 새로 짓거나 한 단계 올린다. */
export function build(guild, user, name, now = Date.now()) {
  return tx(() => {
    const h = hideout(guild, user, now);
    const info = catalog.pick(guild, 'rooms', name);
    const have = h.rooms.find((r) => r.name === name);
    const level = (have?.level ?? 0) + 1;
    if (level > settings(guild).hideoutLevels) throw new UserError('이미 가장 높은 단계입니다.');
    if (!have && h.rooms.length >= h.info.slots) throw new UserError(`시설 ${h.info.slots}칸이 모두 찼습니다. 더 넓은 곳으로 이사하거나 \`/거주지 철거\`로 비워 주세요.`);
    settle(guild, user, now);
    const cost = roomCost(info, level);
    const balance = rp.changeBalance(guild, user, -cost, `거주지 시설: ${name} ${level}단계`);
    run('INSERT INTO rooms VALUES (?,?,?,1,?) ON CONFLICT DO UPDATE SET level = level + 1, spent = spent + excluded.spent', guild, user, name, cost);
    return { room: info, level, cost, balance };
  });
}

export function demolish(guild, user, name, now = Date.now()) {
  return tx(() => {
    const room = hideout(guild, user, now).rooms.find((r) => r.name === name);
    if (!room) throw new UserError('짓지 않은 시설입니다.');
    settle(guild, user, now);
    run('DELETE FROM rooms WHERE guild = ? AND user = ? AND name = ?', guild, user, name);
    const back = refundOf(guild, room.spent);
    return { back, balance: rp.changeBalance(guild, user, back, `거주지 철거: ${name}`) };
  });
}

export function collect(guild, user, now = Date.now()) {
  return tx(() => {
    const h = hideout(guild, user, now);
    if (!h.pending) throw new UserError(h.hourly ? '아직 쌓인 수입이 없습니다.' : '수입이 나는 시설이 없습니다. `/거주지 시설`에서 확인해 보세요.');
    return { name: h.name, amount: settle(guild, user, now), balance: rp.wallet(guild, user).balance };
  });
}

/** 쉬면 일하기, 의뢰, 사냥을 바로 다시 할 수 있다. 기다릴 것이 없으면 횟수를 쓰지 않는다. */
export function rest(guild, user, now = Date.now()) {
  return tx(() => {
    const h = hideout(guild, user, now);
    if (!h.rests) throw new UserError('오늘은 더 쉴 수 없습니다. 자정(한국 시간)에 초기화됩니다.');
    const s = settings(guild);
    const w = rp.wallet(guild, user);
    if (!['work', 'hunt', 'errand'].some((x) => w[`${x}_at`] + s[`${x}Cooldown`] * 60_000 > now)) throw new UserError('기다릴 일이 없어 쉴 필요가 없습니다.');
    const today = dayKey(now);
    run('UPDATE wallets SET work_at = 0, hunt_at = 0, errand_at = 0 WHERE guild = ? AND user = ?', guild, user);
    run('UPDATE hideouts SET rested = ?, rest_day = ? WHERE guild = ? AND user = ?', h.rest_day === today ? h.rested + 1 : 1, today, guild, user);
    return { name: h.name, left: h.rests - 1 };
  });
}

const erase = (guild, user) => {
  run('DELETE FROM rooms WHERE guild = ? AND user = ?', guild, user);
  run('DELETE FROM hideouts WHERE guild = ? AND user = ?', guild, user);
};

export function leave(guild, user, now = Date.now()) {
  return tx(() => {
    const h = hideout(guild, user, now);
    const amount = h.refund + h.pending;
    rp.changeBalance(guild, user, amount, `거주지 정리: ${h.name}`);
    erase(guild, user);
    return { hideout: h, amount };
  });
}

// ── 관리자가 목록에서 지울 때: 들인 돈을 전부 돌려준다
export function closeKind(guild, kind, now = Date.now()) {
  const owners = all('SELECT user FROM hideouts WHERE guild = ? AND kind = ?', guild, kind);
  let paid = 0;
  for (const { user } of owners) {
    const h = read(guild, user, now);
    const amount = h.spent + h.rooms.reduce((n, r) => n + r.spent, 0) + h.pending;
    rp.changeBalance(guild, user, amount, `거주지 정리: ${kind}`);
    erase(guild, user);
    paid += amount;
  }
  return { users: owners.length, paid };
}
export function closeRoom(guild, name, now = Date.now()) {
  const owners = all('SELECT user, spent FROM rooms WHERE guild = ? AND name = ?', guild, name);
  for (const { user, spent } of owners) {
    settle(guild, user, now);
    rp.changeBalance(guild, user, spent, `시설 정리: ${name}`);
  }
  run('DELETE FROM rooms WHERE guild = ? AND name = ?', guild, name);
  return { users: owners.length, paid: owners.reduce((n, r) => n + r.spent, 0) };
}

// ── v1.4.0의 부동산은 거주지로 바뀌었다. 가지고 있던 것은 그때의 가장 높은 시세로 한 번만 돌려준다
const OLD = { '천공월아 제3 주거지': [5000, 40], '천공월아 제2 주거지': [8000, 30], '천공월아 제1 주거지': [12000, 20], '카엘리스칼레프 상가': [25000, 12], '스텔마레 해안 저택': [60000, 6], '아스트랄리스 방벽 저택': [150000, 3] };
export function convertEstates() {
  if (!get("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'estates'")) return;
  tx(() => {
    for (const r of all('SELECT * FROM estates')) {
      const changed = JSON.parse(get("SELECT json FROM catalog WHERE guild = ? AND kind = 'estates' AND name = ?", r.guild, r.name)?.json ?? 'null');
      const [price, units] = changed ? [changed.price, changed.units] : OLD[r.name] ?? [0, 1];
      const { n } = get('SELECT SUM(qty) n FROM estates WHERE guild = ? AND name = ?', r.guild, r.name);
      const surge = (settings(r.guild).estateSurge ?? 100) / 100;
      const amount = Math.round(price * (1 + surge * Math.min((n - 1) / units, 1))) * r.qty;
      if (amount) rp.changeBalance(r.guild, r.user, amount, `부동산 환불: ${r.name}`);
    }
    // 서버가 직접 만든 부동산은 세 칸짜리 거주지로 옮긴다
    for (const r of all("SELECT * FROM catalog WHERE kind = 'estates'")) {
      const x = JSON.parse(r.json);
      if (x && !OLD[r.name]) run("INSERT OR IGNORE INTO catalog VALUES (?, 'hideouts', ?, ?)", r.guild, r.name, JSON.stringify({ name: x.name, price: x.price, slots: 3, descr: x.descr }));
    }
    run("DELETE FROM catalog WHERE kind = 'estates'");
    run('DELETE FROM estates');
  });
}
convertEstates();

export const effectText = (r, level = 1) => {
  const n = (r.value * level).toLocaleString('ko-KR');
  return { rest: `하루 휴식 +${n}회`, work: `일하기 보수 +${n}%`, errand: `의뢰 성공률 +${n}%p`, hunt: `사냥 성공률 +${n}%p`, xp: `사냥 경험치 +${n}%`, income: `시간당 수입 +${n}` }[r.effect];
};
