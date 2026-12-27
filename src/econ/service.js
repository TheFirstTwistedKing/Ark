import { readFileSync } from 'node:fs';
import { all, get, run, tx } from '../db.js';
import { settings } from '../settings.js';
import { UserError, clamp, dayKey, josa } from '../lib/util.js';
import * as rp from '../rp/service.js';

export const { stocks: STOCKS, jobs: JOBS, errands: ERRANDS, items: ITEMS, shops: SHOPS } = JSON.parse(readFileSync(new URL('./data.json', import.meta.url), 'utf8'));
const HOUR = 3_600_000;
const num = (n) => n.toLocaleString('ko-KR');
const pick = (list, name, label) => {
  const found = list.find((x) => x.name === name);
  if (!found) throw new UserError(`그런 ${josa(label, '이')} 없습니다. 목록에서 골라 주세요.`);
  return found;
};

// ── 직업
export const JOB_RANKS = ['수습', '정식', '선임', '책임', '총괄'];
const PER_RANK = 10; // 이 횟수만큼 일할 때마다 직급이 오르고 보수가 10% 늘어난다

/** career는 직업을 바꿔도 남는 전체 경력, worked는 지금 직업에서 일한 횟수 */
export function employment(guild, user) {
  const row = get('SELECT * FROM careers WHERE guild = ? AND user = ?', guild, user) ?? { job: null, worked: 0, career: 0 };
  const job = JOBS.find((j) => j.name === row.job) ?? null;
  const rank = job ? Math.min(Math.floor(row.worked / PER_RANK), JOB_RANKS.length - 1) : 0;
  return { ...row, job, rank, next: job && rank < JOB_RANKS.length - 1 ? (rank + 1) * PER_RANK - row.worked : 0 };
}

export function chooseJob(guild, user, name) {
  const job = pick(JOBS, name, '직업');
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
  const after = employment(guild, user).rank;
  return after > before ? JOB_RANKS[after] : null;
}

export function work(guild, user, now = Date.now(), rng = Math.random) {
  return tx(() => {
    const { job, rank } = employment(guild, user);
    const [low, high] = job?.pay ?? [100, 100];
    const rate = ((low + rng() * (high - low)) / 100) * (1 + rank * 0.1);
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
  return ERRANDS.map((e) => ({
    label: e.label,
    title: e.titles[Math.floor(rng() * e.titles.length)],
    chance: Math.min(e.chance + rank * 2 + (job?.errand ?? 0), 95),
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
export const USES_PER_DAY = 3;
export const bag = (guild, user) => all('SELECT item, n FROM bag WHERE guild = ? AND user = ? AND n > 0 ORDER BY item', guild, user)
  .map((r) => ({ ...ITEMS.find((x) => x.name === r.item), n: r.n })).filter((x) => x.name);

export function buyItem(guild, user, name, count = 1) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 99) throw new UserError('개수는 1에서 99까지입니다.');
  const item = pick(ITEMS, name, '상품');
  return tx(() => {
    const balance = rp.changeBalance(guild, user, -item.price * count, `구매: ${name} ${count}개`);
    run('INSERT INTO bag VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET n = n + excluded.n', guild, user, name, count);
    return { item, balance };
  });
}

/** 대기 시간을 돈으로 끝없이 건너뛰지 못하도록 종류마다 하루 사용 횟수를 막는다. */
export function useItem(guild, user, name, now = Date.now()) {
  const item = pick(ITEMS, name, '도구');
  return tx(() => {
    if (!run('UPDATE bag SET n = n - 1 WHERE guild = ? AND user = ? AND item = ? AND n > 0', guild, user, name).changes) throw new UserError('가방에 없는 도구입니다.');
    const day = dayKey(now);
    const used = get('SELECT n FROM item_uses WHERE guild = ? AND user = ? AND item = ? AND day = ?', guild, user, name, day)?.n ?? 0;
    if (used >= USES_PER_DAY) throw new UserError(`${josa(name, '은')} 하루에 ${USES_PER_DAY}번까지 쓸 수 있습니다.`);
    const w = rp.wallet(guild, user);
    if (item.effect === 'xp') {
      rp.character(guild, user);
      run('UPDATE characters SET xp = xp + ? WHERE guild = ? AND user = ?', item.value, guild, user);
    } else if (item.effect === 'boost') {
      if (w.hunt_boost) throw new UserError('이미 효과가 남아 있습니다. 사냥을 한 번 한 뒤에 쓰세요.');
      run('UPDATE wallets SET hunt_boost = ? WHERE guild = ? AND user = ?', item.value, guild, user);
    } else {
      const column = `${item.effect}_at`; // work_at, hunt_at, errand_at
      if (w[column] + settings(guild)[`${item.effect}Cooldown`] * 60_000 <= now) throw new UserError('기다릴 시간이 없어 쓸 필요가 없습니다.');
      run(`UPDATE wallets SET ${column} = 0 WHERE guild = ? AND user = ?`, guild, user);
    }
    run('INSERT INTO item_uses VALUES (?,?,?,?,1) ON CONFLICT DO UPDATE SET n = CASE WHEN day = excluded.day THEN n + 1 ELSE 1 END, day = excluded.day', guild, user, name, day);
    return { item, left: USES_PER_DAY - used - 1 };
  });
}

// ── 주식
const HISTORY = 48;
const CATCH_UP = 200; // 오래 쉰 서버가 한꺼번에 계산하는 양의 한도
const normal = (rng) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());

/** 한 번의 가격 변동. 기준가 쪽으로 약하게 끌어당겨 한없이 오르거나 내리지 않는다. */
export function nextPrice(stock, price, rng = Math.random) {
  let news = null;
  let move = stock.sigma * normal(rng) - stock.sigma ** 2 / 2 + 0.001 * Math.log(stock.base / price);
  if (rng() < 0.02) {
    const up = rng() < 0.5;
    news = up ? stock.up : stock.down;
    move += (up ? 1 : -1) * (0.05 + rng() * 0.07);
  }
  return { price: clamp(price * Math.exp(move), stock.base / 10, stock.base * 10), news };
}

/** 지난 시간만큼 시세를 진행한다. 타이머 없이 볼 때마다 따라잡으므로 재시작에도 이어진다. */
export function market(guild, now = Date.now(), rng = Math.random) {
  const s = settings(guild);
  if (!s.stock) throw new UserError('이 서버에서는 주식을 쓸 수 없습니다.');
  const step = s.stockMinutes * 60_000;
  return tx(() => STOCKS.map((stock) => {
    const row = get('SELECT * FROM stocks WHERE guild = ? AND name = ?', guild, stock.name)
      ?? { price: stock.base, prev: stock.base, at: now - 24 * step, news: null, news_at: 0 };
    let steps = Math.floor((now - row.at) / step);
    if (steps > 0) {
      if (steps > CATCH_UP) { row.at += (steps - CATCH_UP) * step; steps = CATCH_UP; }
      for (; steps > 0; steps--) {
        row.at += step;
        const next = nextPrice(stock, row.price, rng);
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

// 시세는 매매 트랜잭션 밖에서 먼저 확정한다. 안에서 하면 매매가 실패할 때 가격까지 되돌아가 다시 뽑힌다
export function buyStock(guild, user, name, qty, now = Date.now(), rng = Math.random) {
  checkQty(qty);
  const { stockMax, stockFee } = settings(guild);
  const stock = pick(market(guild, now, rng), name, '종목');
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
  const stock = pick(market(guild, now, rng), name, '종목');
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
export const MAX_LEVEL = 10;
export const FULL_HOURS = 12; // 정산하지 않으면 이만큼까지만 쌓인다
const needBiz = (guild) => { if (!settings(guild).biz) throw new UserError('이 서버에서는 가게를 쓸 수 없습니다.'); };
/** 별점 3점, 규모 1단계 기준 시간당 매출 */
export const baseRate = (guild, kind) => Math.round((kind.rate * settings(guild).bizIncome) / 100);

export function shop(guild, user, now = Date.now(), other = false) {
  needBiz(guild);
  const row = get('SELECT * FROM shops WHERE guild = ? AND user = ?', guild, user);
  if (!row) throw new UserError(other ? '그 사람은 가게가 없습니다.' : '가게가 없습니다. `/가게 열기`로 시작하세요.');
  const info = SHOPS.find((x) => x.name === row.kind);
  const { n, total } = get('SELECT COUNT(*) n, COALESCE(SUM(stars), 0) total FROM reviews WHERE guild = ? AND owner = ?', guild, user);
  // 3점짜리 평가 셋이 깔려 있다고 보고 평균을 낸다. 첫 평가 하나에 크게 흔들리지 않는다
  const stars = clamp(Math.round(((9 + total) / (3 + n)) * 2) / 2, 0.5, 5);
  const rate = Math.round(baseRate(guild, info) * row.level * (1 + (stars - 3) * 0.15));
  const hours = clamp((now - row.at) / HOUR, 0, FULL_HOURS);
  return { ...row, info, stars, reviews: n, rate, hours, pending: Math.floor(rate * hours), upgrade: row.level < MAX_LEVEL ? info.price * row.level : 0, refund: Math.floor(row.spent * 0.3) };
}

export function openShop(guild, user, kindName, name, now = Date.now()) {
  needBiz(guild);
  const kind = pick(SHOPS, kindName, '업종');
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
    const [factor, event] = luck < 0.1 ? [1.5, s.info.up] : luck < 0.2 ? [0.5, s.info.down] : [1, null];
    const amount = Math.floor(s.pending * factor);
    run('UPDATE shops SET at = ? WHERE guild = ? AND user = ?', now, guild, user);
    return { shop: s, amount, event, balance: rp.changeBalance(guild, user, amount, `가게 정산: ${s.name}`) };
  });
}

export function upgradeShop(guild, user, now = Date.now()) {
  return tx(() => {
    const s = shop(guild, user, now);
    if (!s.upgrade) throw new UserError('더 키울 수 없습니다.');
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
