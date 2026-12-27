import { all, get, run, tx } from '../db.js';
import { settings } from '../settings.js';
import { UserError, clamp, dayKey, josa } from '../lib/util.js';
import * as rp from '../rp/service.js';
import * as catalog from './catalog.js';
import { closeKind, closeRoom } from './hideout.js';
import { bonus } from './rooms.js';

const { list, pick } = catalog;
const HOUR = 3_600_000;
const num = (n) => n.toLocaleString('ko-KR');

// ── 직업
/** career는 직업을 바꿔도 남는 전체 경력, worked는 지금 직업에서 일한 횟수 */
export function employment(guild, user) {
  const row = get('SELECT * FROM careers WHERE guild = ? AND user = ?', guild, user) ?? { job: null, worked: 0, career: 0 };
  const { jobRanks, jobEvery } = settings(guild);
  const job = (row.job && catalog.find(guild, 'jobs', row.job)) || null;
  const rank = job ? Math.min(Math.floor(row.worked / jobEvery), jobRanks.length - 1) : 0;
  return { ...row, job, rank, title: jobRanks[rank], next: job && rank < jobRanks.length - 1 ? (rank + 1) * jobEvery - row.worked : 0 };
}

export function chooseJob(guild, user, name) {
  const job = pick(guild, 'jobs', name);
  const now = employment(guild, user);
  if (now.job?.name === name) throw new UserError('이미 그 직업입니다.');
  if (now.career < job.career) throw new UserError(`경력 ${job.career}회가 필요합니다. 지금은 ${now.career}회입니다.`);
  run('INSERT INTO careers (guild, user, job) VALUES (?,?,?) ON CONFLICT DO UPDATE SET job = excluded.job, worked = 0', guild, user, name);
  return job;
}

export function quitJob(guild, user) {
  const { job } = employment(guild, user);
  if (!job) throw new UserError('지금은 직업이 없습니다.');
  run('UPDATE careers SET job = NULL, worked = 0 WHERE guild = ? AND user = ?', guild, user);
  return job;
}

/** 경력을 1회 쌓고, 직급이 올랐으면 새 직급 이름을 돌려준다. */
function addCareer(guild, user) {
  const before = employment(guild, user).rank;
  run('INSERT INTO careers (guild, user, worked, career) VALUES (?,?,1,1) ON CONFLICT DO UPDATE SET worked = worked + 1, career = career + 1', guild, user);
  const after = employment(guild, user);
  return after.rank > before ? after.title : null;
}

export function work(guild, user, now = Date.now(), rng = Math.random) {
  return tx(() => {
    const { job, rank } = employment(guild, user);
    const [low, high] = job?.pay ?? [100, 100];
    const rate = ((low + rng() * (high - low)) / 100) * (1 + (rank * settings(guild).jobBonus) / 100) * (1 + bonus(guild, user, 'work') / 100);
    const result = rp.work(guild, user, now, rng, rate);
    return { ...result, job, promoted: addCareer(guild, user) };
  });
}

// ── 의뢰
/** 난이도마다 하나씩 뽑는다. 보수는 서버의 일하기 보상에 맞춰 정해진다. */
export function errands(guild, user, now = Date.now(), rng = Math.random) {
  const s = settings(guild);
  rp.checkCooldown(guild, user, 'errand_at', s.errandCooldown, now);
  const { job, rank } = employment(guild, user);
  const room = bonus(guild, user, 'errand');
  return list(guild, 'errands').map((e) => ({
    label: e.name,
    title: e.titles[Math.floor(rng() * e.titles.length)],
    chance: Math.max(e.chance, Math.min(e.chance + rank * s.errandBonus + (job?.errand ?? 0) + room, 95)),
    pay: Math.round(((s.workMin + s.workMax) / 2) * e.pay),
  }));
}

export function runErrand(guild, user, errand, now = Date.now(), rng = Math.random) {
  return tx(() => {
    rp.cooldown(guild, user, 'errand_at', settings(guild).errandCooldown, now);
    const win = rng() * 100 < errand.chance;
    if (win && errand.pay) rp.changeBalance(guild, user, errand.pay, `의뢰: ${errand.title}`);
    return { win, promoted: win ? addCareer(guild, user) : null, balance: rp.wallet(guild, user).balance };
  });
}

// ── 도구
export const bag = (guild, user) => all('SELECT item, n FROM bag WHERE guild = ? AND user = ? AND n > 0 ORDER BY item', guild, user)
  .map((r) => ({ ...catalog.find(guild, 'items', r.item), n: r.n })).filter((x) => x.name);

export function buyItem(guild, user, name, count = 1) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 99) throw new UserError('개수는 1에서 99까지입니다.');
  const item = pick(guild, 'items', name);
  return tx(() => {
    const balance = rp.changeBalance(guild, user, -item.price * count, `구매: ${name} ${count}개`);
    run('INSERT INTO bag VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET n = n + excluded.n', guild, user, name, count);
    return { item, balance };
  });
}

/** 대기 시간을 돈으로 끝없이 건너뛰지 못하도록 종류마다 하루 사용 횟수를 막는다. */
export function useItem(guild, user, name, now = Date.now()) {
  const item = pick(guild, 'items', name);
  const { itemUses } = settings(guild);
  return tx(() => {
    if (!run('UPDATE bag SET n = n - 1 WHERE guild = ? AND user = ? AND item = ? AND n > 0', guild, user, name).changes) throw new UserError('가방에 없는 도구입니다.');
    const day = dayKey(now);
    const used = get('SELECT n FROM item_uses WHERE guild = ? AND user = ? AND item = ? AND day = ?', guild, user, name, day)?.n ?? 0;
    if (used >= itemUses) throw new UserError(`${josa(name, '은')} 하루에 ${itemUses}번까지 쓸 수 있습니다.`);
    const w = rp.wallet(guild, user);
    if (item.effect === 'xp') {
      rp.character(guild, user);
      run('UPDATE characters SET xp = xp + ? WHERE guild = ? AND user = ?', item.value, guild, user);
    } else if (item.effect === 'boost') {
      if (w.hunt_boost) throw new UserError('이미 효과가 남아 있습니다. 사냥을 한 번 한 뒤에 쓰세요.');
      run('UPDATE wallets SET hunt_boost = ? WHERE guild = ? AND user = ?', item.value, guild, user);
    } else if (item.effect !== 'none') {
      const column = `${item.effect}_at`; // work_at, hunt_at, errand_at
      if (w[column] + settings(guild)[`${item.effect}Cooldown`] * 60_000 <= now) throw new UserError('기다릴 시간이 없어 쓸 필요가 없습니다.');
      run(`UPDATE wallets SET ${column} = 0 WHERE guild = ? AND user = ?`, guild, user);
    }
    run('INSERT INTO item_uses VALUES (?,?,?,?,1) ON CONFLICT DO UPDATE SET n = CASE WHEN day = excluded.day THEN n + 1 ELSE 1 END, day = excluded.day', guild, user, name, day);
    return { item, left: itemUses - used - 1 };
  });
}

// ── 주식
const HISTORY = 48;
const CATCH_UP = 200; // 오래 쉰 서버가 한꺼번에 계산하는 양의 한도
const normal = (rng) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());

/** 한 번의 가격 변동. 기준가 쪽으로 약하게 끌어당겨 한없이 오르거나 내리지 않는다. */
export function nextPrice(stock, price, rng = Math.random, newsRate = 0.02) {
  let news = null;
  let move = stock.sigma * normal(rng) - stock.sigma ** 2 / 2 + 0.001 * Math.log(stock.base / price);
  if (rng() < newsRate) {
    const up = rng() < 0.5;
    news = up ? stock.up : stock.down;
    move += (up ? 1 : -1) * (0.05 + rng() * 0.07);
  }
  return { price: clamp(price * Math.exp(move), stock.base / 10, stock.base * 10), news };
}

/** 지난 시간만큼 시세를 진행한다. 타이머 없이 볼 때마다 따라잡으므로 재시작에도 이어진다. */
export function market(guild, now = Date.now(), rng = Math.random) {
  if (!settings(guild).stock) throw new UserError('이 서버에서는 주식을 쓸 수 없습니다.');
  return advance(guild, now, rng);
}

function advance(guild, now, rng) {
  const s = settings(guild);
  const step = s.stockMinutes * 60_000;
  return tx(() => list(guild, 'stocks').map((stock) => {
    const row = get('SELECT * FROM stocks WHERE guild = ? AND name = ?', guild, stock.name)
      ?? { price: stock.base, prev: stock.base, at: now - 24 * step, news: null, news_at: 0 };
    let steps = Math.floor((now - row.at) / step);
    if (steps > 0) {
      if (steps > CATCH_UP) { row.at += (steps - CATCH_UP) * step; steps = CATCH_UP; }
      for (; steps > 0; steps--) {
        row.at += step;
        const next = nextPrice(stock, row.price, rng, s.stockNews / 100);
        row.prev = row.price;
        row.price = next.price;
        if (next.news) { row.news = next.news; row.news_at = row.at; }
        run('INSERT OR REPLACE INTO stock_prices VALUES (?,?,?,?)', guild, stock.name, row.at, row.price);
      }
      run('INSERT OR REPLACE INTO stocks VALUES (?,?,?,?,?,?,?)', guild, stock.name, row.price, row.prev, row.at, row.news, row.news_at);
      run('DELETE FROM stock_prices WHERE guild = ?1 AND name = ?2 AND at NOT IN (SELECT at FROM stock_prices WHERE guild = ?1 AND name = ?2 ORDER BY at DESC LIMIT ?3)', guild, stock.name, HISTORY);
    }
    const price = Math.max(1, Math.round(row.price));
    return { ...stock, price, change: price / Math.max(1, Math.round(row.prev)) - 1, news: row.news, newsAt: row.news_at, nextAt: row.at + step };
  }));
}

export const priceHistory = (guild, name) => all('SELECT at, price FROM stock_prices WHERE guild = ? AND name = ? ORDER BY at', guild, name);
const holding = (guild, user, name) => get('SELECT * FROM holdings WHERE guild = ? AND user = ? AND name = ?', guild, user, name) ?? { qty: 0, cost: 0 };
const checkQty = (n) => { if (!Number.isSafeInteger(n) || n < 1) throw new UserError('수량은 1 이상이어야 합니다.'); };

function quote(guild, name, now, rng) {
  pick(guild, 'stocks', name);
  return market(guild, now, rng).find((x) => x.name === name);
}

// 시세는 매매 트랜잭션 밖에서 먼저 확정한다. 안에서 하면 매매가 실패할 때 가격까지 되돌아가 다시 뽑힌다
export function buyStock(guild, user, name, qty, now = Date.now(), rng = Math.random) {
  checkQty(qty);
  const { stockMax, stockFee } = settings(guild);
  const stock = quote(guild, name, now, rng);
  return tx(() => {
    const owned = holding(guild, user, name).qty;
    if (owned + qty > stockMax) throw new UserError(`한 종목은 ${num(stockMax)}주까지 가질 수 있습니다. 지금 ${num(owned)}주를 가지고 있습니다.`);
    const fee = Math.ceil((stock.price * qty * stockFee) / 100);
    const total = stock.price * qty + fee;
    const balance = rp.changeBalance(guild, user, -total, `주식 구매: ${name} ${qty}주`);
    run('INSERT INTO holdings VALUES (?,?,?,?,?) ON CONFLICT DO UPDATE SET qty = qty + excluded.qty, cost = cost + excluded.cost', guild, user, name, qty, total);
    return { stock, fee, total, balance, qty: owned + qty };
  });
}

export function sellStock(guild, user, name, qty, now = Date.now(), rng = Math.random) {
  checkQty(qty);
  const { stockFee } = settings(guild);
  const stock = quote(guild, name, now, rng);
  return tx(() => {
    const mine = holding(guild, user, name);
    if (mine.qty < qty) throw new UserError(`${num(mine.qty)}주만 가지고 있습니다.`);
    const fee = Math.ceil((stock.price * qty * stockFee) / 100);
    const total = stock.price * qty - fee;
    const cost = Math.round((mine.cost * qty) / mine.qty);
    const balance = rp.changeBalance(guild, user, total, `주식 판매: ${name} ${qty}주`);
    if (mine.qty === qty) run('DELETE FROM holdings WHERE guild = ? AND user = ? AND name = ?', guild, user, name);
    else run('UPDATE holdings SET qty = qty - ?, cost = cost - ? WHERE guild = ? AND user = ? AND name = ?', qty, cost, guild, user, name);
    return { stock, fee, total, balance, profit: total - cost, qty: mine.qty - qty };
  });
}

export function portfolio(guild, user, now = Date.now(), rng = Math.random) {
  const prices = new Map(market(guild, now, rng).map((x) => [x.name, x.price]));
  return all('SELECT * FROM holdings WHERE guild = ? AND user = ? ORDER BY name', guild, user)
    .filter((h) => prices.has(h.name)).map((h) => ({ ...h, value: prices.get(h.name) * h.qty }));
}

// ── 가게
const needBiz = (guild) => { if (!settings(guild).biz) throw new UserError('이 서버에서는 가게를 쓸 수 없습니다.'); };
/** 별점 3점, 규모 1단계 기준 시간당 매출 */
export const baseRate = (guild, kind) => Math.round((kind.rate * settings(guild).bizIncome) / 100);

export function shop(guild, user, now = Date.now(), other = false) {
  needBiz(guild);
  const s = settings(guild);
  const row = get('SELECT * FROM shops WHERE guild = ? AND user = ?', guild, user);
  if (!row) throw new UserError(other ? '그 사람은 가게가 없습니다.' : '가게가 없습니다. `/가게 열기`로 시작하세요.');
  const info = catalog.find(guild, 'shops', row.kind) ?? { name: row.kind, price: 0, rate: 0, up: '', down: '' };
  const { n, total } = get('SELECT COUNT(*) n, COALESCE(SUM(stars), 0) total FROM reviews WHERE guild = ? AND owner = ?', guild, user);
  // 3점짜리 평가 셋이 깔려 있다고 보고 평균을 낸다. 첫 평가 하나에 크게 흔들리지 않는다
  const stars = clamp(Math.round(((9 + total) / (3 + n)) * 2) / 2, 0.5, 5);
  const rate = Math.round(baseRate(guild, info) * row.level * (1 + ((stars - 3) * s.bizStar) / 100));
  const hours = clamp((now - row.at) / HOUR, 0, s.bizHours);
  return { ...row, info, stars, reviews: n, rate, hours, pending: Math.floor(rate * hours), canUpgrade: row.level < s.bizLevels, upgrade: info.price * row.level, refund: Math.floor((row.spent * s.bizRefund) / 100) };
}

export function openShop(guild, user, kindName, name, now = Date.now()) {
  needBiz(guild);
  const kind = pick(guild, 'shops', kindName);
  return tx(() => {
    if (get('SELECT 1 x FROM shops WHERE guild = ? AND user = ?', guild, user)) throw new UserError('가게는 한 사람당 하나입니다.');
    rp.changeBalance(guild, user, -kind.price, `개업: ${name}`);
    run('INSERT INTO shops (guild, user, kind, name, level, at, spent) VALUES (?,?,?,?,1,?,?)', guild, user, kindName, name, now, kind.price);
    return shop(guild, user, now);
  });
}

export function settleShop(guild, user, now = Date.now(), rng = Math.random) {
  return tx(() => {
    const s = shop(guild, user, now);
    if (s.hours < 1) throw new UserError('정산은 한 시간 이상 영업한 뒤에 할 수 있습니다.');
    const luck = rng();
    const odds = settings(guild).bizEvent / 100;
    const [factor, event] = luck < odds ? [1.5, s.info.up] : luck < odds * 2 ? [0.5, s.info.down] : [1, null];
    const amount = Math.floor(s.pending * factor);
    run('UPDATE shops SET at = ? WHERE guild = ? AND user = ?', now, guild, user);
    return { shop: s, amount, event, balance: rp.changeBalance(guild, user, amount, `가게 정산: ${s.name}`) };
  });
}

export function upgradeShop(guild, user, now = Date.now()) {
  return tx(() => {
    const s = shop(guild, user, now);
    if (!s.canUpgrade) throw new UserError('더 키울 수 없습니다.');
    // 쌓인 매출은 키우기 전 기준으로 먼저 준다
    if (s.pending) rp.changeBalance(guild, user, s.pending, `가게 정산: ${s.name}`);
    const balance = rp.changeBalance(guild, user, -s.upgrade, `가게 확장: ${s.name}`);
    run('UPDATE shops SET level = level + 1, spent = spent + ?, at = ? WHERE guild = ? AND user = ?', s.upgrade, now, guild, user);
    return { shop: shop(guild, user, now), cost: s.upgrade, settled: s.pending, balance };
  });
}

export function closeShop(guild, user, now = Date.now()) {
  return tx(() => {
    const s = shop(guild, user, now);
    const amount = s.refund + s.pending;
    rp.changeBalance(guild, user, amount, `폐업: ${s.name}`);
    run('DELETE FROM shops WHERE guild = ? AND user = ?', guild, user);
    run('DELETE FROM reviews WHERE guild = ? AND owner = ?', guild, user);
    return { shop: s, amount };
  });
}

export function reviewShop(guild, reviewer, owner, stars, now = Date.now()) {
  if (reviewer === owner) throw new UserError('자기 가게는 평가할 수 없습니다.');
  return tx(() => {
    shop(guild, owner, now, true);
    run('INSERT OR REPLACE INTO reviews VALUES (?,?,?,?)', guild, owner, reviewer, stars);
    return shop(guild, owner, now, true);
  });
}

export function shopRanking(guild, now = Date.now()) {
  needBiz(guild);
  return all('SELECT user FROM shops WHERE guild = ?', guild).map((r) => shop(guild, r.user, now)).sort((a, b) => b.rate - a.rate).slice(0, 10);
}

// ── 항목 삭제: 유저가 가진 것을 돈으로 돌려준 뒤 목록에서 뺀다
const payAll = (guild, rows, reason) => {
  for (const r of rows) rp.changeBalance(guild, r.user, r.amount, reason);
  return { users: rows.length, paid: rows.reduce((n, r) => n + r.amount, 0) };
};
const CLEAN = {
  errands: () => ({ users: 0, paid: 0 }),
  jobs(guild, name) {
    return { users: Number(run('UPDATE careers SET job = NULL, worked = 0 WHERE guild = ? AND job = ?', guild, name).changes), paid: 0 };
  },
  items(guild, name) {
    const { price } = pick(guild, 'items', name);
    const paid = payAll(guild, all('SELECT user, n FROM bag WHERE guild = ? AND item = ? AND n > 0', guild, name).map((r) => ({ user: r.user, amount: r.n * price })), `도구 정리: ${name}`);
    run('DELETE FROM bag WHERE guild = ? AND item = ?', guild, name);
    run('DELETE FROM item_uses WHERE guild = ? AND item = ?', guild, name);
    return paid;
  },
  stocks(guild, name, now) {
    const { price } = advance(guild, now, Math.random).find((x) => x.name === name);
    const paid = payAll(guild, all('SELECT user, qty FROM holdings WHERE guild = ? AND name = ?', guild, name).map((r) => ({ user: r.user, amount: r.qty * price })), `상장 폐지: ${name}`);
    for (const table of ['holdings', 'stocks', 'stock_prices']) run(`DELETE FROM ${table} WHERE guild = ? AND name = ?`, guild, name);
    return paid;
  },
  shops(guild, name) {
    const rows = all('SELECT user, spent FROM shops WHERE guild = ? AND kind = ?', guild, name);
    const paid = payAll(guild, rows.map((r) => ({ user: r.user, amount: r.spent })), `업종 정리: ${name}`);
    for (const r of rows) run('DELETE FROM reviews WHERE guild = ? AND owner = ?', guild, r.user);
    run('DELETE FROM shops WHERE guild = ? AND kind = ?', guild, name);
    return paid;
  },
  hideouts: closeKind,
  rooms: closeRoom,
};

export function removeEntry(guild, kind, name, now = Date.now()) {
  return tx(() => {
    pick(guild, kind, name);
    if (list(guild, kind).length <= 1) throw new UserError(`${josa(catalog.KINDS[kind].label, '은')} 최소 한 개 남아 있어야 합니다.`);
    const result = CLEAN[kind](guild, name, now);
    catalog.remove(guild, kind, name);
    return result;
  });
}

/** 기본 목록으로 되돌린다. 직접 만든 항목은 삭제할 때와 똑같이 정리한다. */
export function resetEntries(guild, kind, now = Date.now()) {
  return tx(() => {
    const result = { users: 0, paid: 0 };
    for (const { name } of catalog.custom(guild, kind)) {
      const one = CLEAN[kind](guild, name, now);
      result.users += one.users;
      result.paid += one.paid;
    }
    catalog.restore(guild, kind);
    return result;
  });
}
