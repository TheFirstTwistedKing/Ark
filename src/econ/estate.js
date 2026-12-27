import { all, get, run, tx } from '../db.js';
import { settings } from '../settings.js';
import { UserError, clamp, josa } from '../lib/util.js';
import * as rp from '../rp/service.js';
import * as catalog from './catalog.js';

const HOUR = 3_600_000;
const check = (guild) => { if (!settings(guild).estate) throw new UserError('이 서버에서는 부동산을 쓸 수 없습니다.'); };
const row = (guild, user, name) => get('SELECT * FROM estates WHERE guild = ? AND user = ? AND name = ?', guild, user, name);
const sold = (guild, name) => get('SELECT COALESCE(SUM(qty), 0) n FROM estates WHERE guild = ? AND name = ?', guild, name).n;

/** n채가 팔린 상태의 가격. 팔릴수록 오르고, 되팔면 같은 길로 내려와 혼자 사고팔아서는 돈이 늘지 않는다. */
const priceAt = (guild, e, n) => Math.round(e.price * (1 + (settings(guild).estateSurge / 100) * Math.min(n / e.units, 1)));

export function info(guild, e) {
  const n = sold(guild, e.name);
  const { estateTax, estateRent } = settings(guild);
  const gross = priceAt(guild, e, Math.max(n - 1, 0));
  const tax = Math.ceil((gross * estateTax) / 100);
  return { ...e, left: Math.max(e.units - n, 0), now: priceAt(guild, e, n), gross, tax, net: gross - tax, hourly: Math.round((e.rent * estateRent) / 100) };
}
export function estates(guild) {
  check(guild);
  return catalog.list(guild, 'estates').map((e) => info(guild, e));
}

function pending(guild, r, now) {
  const e = catalog.find(guild, 'estates', r.name);
  const { estateHours, estateRent } = settings(guild);
  return e ? Math.floor(((e.rent * estateRent) / 100) * r.qty * clamp((now - r.at) / HOUR, 0, estateHours)) : 0;
}
/** 채수가 바뀌기 전에 그때까지의 임대료를 먼저 준다. */
function settle(guild, user, name, now) {
  const r = row(guild, user, name);
  if (!r) return 0;
  const amount = pending(guild, r, now);
  if (amount) rp.changeBalance(guild, user, amount, `임대료: ${name}`);
  run('UPDATE estates SET at = ? WHERE guild = ? AND user = ? AND name = ?', now, guild, user, name);
  return amount;
}

export function owned(guild, user, now = Date.now()) {
  check(guild);
  return all('SELECT * FROM estates WHERE guild = ? AND user = ? ORDER BY name', guild, user).map((r) => {
    const e = catalog.find(guild, 'estates', r.name);
    return e && { ...info(guild, e), qty: r.qty, pending: pending(guild, r, now) };
  }).filter(Boolean);
}

function add(guild, user, name, now) {
  const { estateMax } = settings(guild);
  const { n } = get('SELECT COALESCE(SUM(qty), 0) n FROM estates WHERE guild = ? AND user = ?', guild, user);
  if (n >= estateMax) throw new UserError(`부동산은 한 사람이 ${estateMax}채까지 가질 수 있습니다.`);
  const rent = settle(guild, user, name, now);
  run('INSERT INTO estates VALUES (?,?,?,1,?) ON CONFLICT DO UPDATE SET qty = qty + 1', guild, user, name, now);
  return rent;
}
function take(guild, user, name, now) {
  const r = row(guild, user, name);
  if (!r) throw new UserError('가지고 있지 않은 부동산입니다.');
  const rent = settle(guild, user, name, now);
  if (r.qty === 1) run('DELETE FROM estates WHERE guild = ? AND user = ? AND name = ?', guild, user, name);
  else run('UPDATE estates SET qty = qty - 1 WHERE guild = ? AND user = ? AND name = ?', guild, user, name);
  return rent;
}

export function buyEstate(guild, user, name, now = Date.now()) {
  check(guild);
  return tx(() => {
    const e = info(guild, catalog.pick(guild, 'estates', name));
    if (!e.left) throw new UserError('남은 물량이 없습니다. 가진 사람과 `/부동산 거래`로 사고팔 수 있습니다.');
    const rent = add(guild, user, name, now);
    return { estate: e, rent, balance: rp.changeBalance(guild, user, -e.now, `부동산 구매: ${name}`) };
  });
}

export function sellEstate(guild, user, name, now = Date.now()) {
  check(guild);
  return tx(() => {
    const e = info(guild, catalog.pick(guild, 'estates', name));
    const rent = take(guild, user, name, now);
    return { estate: e, rent, balance: rp.changeBalance(guild, user, e.net, `부동산 판매: ${name}`) };
  });
}

export function collectRent(guild, user, now = Date.now()) {
  check(guild);
  return tx(() => {
    const paid = owned(guild, user, now).filter((e) => e.pending).map((e) => ({ name: e.name, amount: settle(guild, user, e.name, now) }));
    if (!paid.length) throw new UserError('받을 임대료가 없습니다.');
    return { paid, total: paid.reduce((n, x) => n + x.amount, 0), balance: rp.wallet(guild, user).balance };
  });
}

/** 유저끼리의 거래. 물량이 그대로라 시세는 움직이지 않는다. */
export function tradeEstate(guild, seller, buyer, name, price, now = Date.now()) {
  check(guild);
  if (!settings(guild).estateTrade) throw new UserError('이 서버에서는 유저끼리 부동산을 거래할 수 없습니다.');
  if (seller === buyer) throw new UserError('자기 자신과는 거래할 수 없습니다.');
  return tx(() => {
    catalog.pick(guild, 'estates', name);
    take(guild, seller, name, now);
    add(guild, buyer, name, now);
    if (price) rp.transfer(guild, buyer, seller, price, `부동산 거래: ${name}`);
  });
}

/** 목록에서 지우기 전에 주인들에게 지금 시세와 밀린 임대료를 준다. */
export function liquidate(guild, name, now = Date.now()) {
  const e = info(guild, catalog.pick(guild, 'estates', name));
  const owners = all('SELECT * FROM estates WHERE guild = ? AND name = ?', guild, name);
  let paid = 0;
  for (const r of owners) {
    const amount = e.gross * r.qty + pending(guild, r, now);
    rp.changeBalance(guild, r.user, amount, `부동산 정리: ${name}`);
    paid += amount;
  }
  run('DELETE FROM estates WHERE guild = ? AND name = ?', guild, name);
  return { users: owners.length, paid };
}
export const ownsAny = (guild, user, name) => {
  if (!row(guild, user, name)) throw new UserError(`${josa(name, '을')} 가지고 있지 않습니다.`);
};
