import { readFileSync } from 'node:fs';
import { all, get, run, tx } from '../db.js';
import { settings } from '../settings.js';
import { bonus } from '../econ/rooms.js';
import { UserError, clamp, dayKey, josa, money, randInt, stamp } from '../lib/util.js';

const WORLD = JSON.parse(readFileSync(new URL('./world.json', import.meta.url), 'utf8'));

// ── 세계관: 서버마다 처음 쓸 때 world.json을 복사하고, 이후엔 서버별로 수정한다
function seed(guild) {
  tx(() => {
    if (!get('SELECT 1 x FROM weapons WHERE guild = ?', guild)) for (const w of WORLD.weapons) saveWeapon(guild, w);
    if (!get('SELECT 1 x FROM locations WHERE guild = ?', guild)) for (const l of WORLD.locations) saveLocation(guild, l);
  });
}
export const saveWeapon = (g, w) => run('INSERT OR REPLACE INTO weapons VALUES (?,?,?,?,?,?)', g, w.name, w.atk, w.price, Number(w.starter), w.descr);
export const saveLocation = (g, l) => run('INSERT OR REPLACE INTO locations VALUES (?,?,?,?,?,?)', g, l.name, l.danger, l.reward, Number(l.starter), l.descr);
export const weapons = (g) => (seed(g), all('SELECT * FROM weapons WHERE guild = ? ORDER BY price, name', g));
export const locations = (g) => (seed(g), all('SELECT * FROM locations WHERE guild = ? ORDER BY danger, name', g));

// 라시안컷 이전의 임시 기본값. 불러오기를 할 때 정리한다
const OLD_WORLD = {
  weapons: ['녹슨 검', '사냥용 활', '정비 해머', '강화 석궁', '용접 창', '심해 작살포'],
  locations: ['상층 갑판', '기관실', '화물 구역', '수몰 구역', '심연 격벽'],
};
const IN_USE = {
  weapons: 'SELECT 1 x FROM characters WHERE guild = ?1 AND weapon = ?2 UNION SELECT 1 FROM inventory WHERE guild = ?1 AND item = ?2',
  locations: 'SELECT 1 x FROM characters WHERE guild = ?1 AND location = ?2',
};

/** 이미 쓰던 서버에 기본 세계관을 넣는다. 서버가 직접 만든 항목과 캐릭터가 가진 것은 건드리지 않는다. */
export function importWorld(guild) {
  return tx(() => {
    const result = { added: 0, removed: 0, kept: [] };
    for (const [table, save] of [['weapons', saveWeapon], ['locations', saveLocation]]) {
      const find = (name) => get(`SELECT 1 x FROM ${table} WHERE guild = ? AND name = ?`, guild, name);
      for (const item of WORLD[table]) if (!find(item.name)) { save(guild, item); result.added++; }
      for (const name of OLD_WORLD[table].filter(find)) {
        if (get(IN_USE[table], guild, name)) {
          run(`UPDATE ${table} SET starter = 0 WHERE guild = ? AND name = ?`, guild, name);
          result.kept.push(name);
        } else {
          run(`DELETE FROM ${table} WHERE guild = ? AND name = ?`, guild, name);
          result.removed++;
        }
      }
      // 같은 이름을 시작용이 아니게 고쳐 둔 서버라도 시작용 하나는 남긴다
      if (!get(`SELECT 1 x FROM ${table} WHERE guild = ? AND starter = 1`, guild)) {
        run(`UPDATE ${table} SET starter = 1 WHERE guild = ? AND name = ?`, guild, WORLD[table][0].name);
      }
    }
    return result;
  });
}

export function removeWorldItem(guild, kind, name) {
  const [table, column, label] = kind === 'weapon' ? ['weapons', 'weapon', '무기'] : ['locations', 'location', '지역'];
  const row = get(`SELECT * FROM ${table} WHERE guild = ? AND name = ?`, guild, name);
  if (!row) throw new UserError(`그런 ${josa(label, '이')} 없습니다.`);
  if (row.starter && get(`SELECT COUNT(*) n FROM ${table} WHERE guild = ? AND starter = 1`, guild).n <= 1) {
    throw new UserError(`시작 ${josa(label, '은')} 최소 한 개 남아 있어야 합니다.`);
  }
  if (get(`SELECT 1 x FROM characters WHERE guild = ? AND ${column} = ?`, guild, name)) {
    throw new UserError(`이 ${josa(label, '을')} 쓰는 캐릭터가 있어 삭제할 수 없습니다.`);
  }
  tx(() => {
    run(`DELETE FROM ${table} WHERE guild = ? AND name = ?`, guild, name);
    if (kind === 'weapon') run('DELETE FROM inventory WHERE guild = ? AND item = ?', guild, name);
  });
}

// ── 경제
export function wallet(guild, user) {
  const { startBalance } = settings(guild);
  const created = run('INSERT OR IGNORE INTO wallets (guild, user, balance) VALUES (?,?,?)', guild, user, startBalance);
  if (created.changes) log(guild, user, startBalance, '정착 지원금');
  return get('SELECT * FROM wallets WHERE guild = ? AND user = ?', guild, user);
}
const log = (g, u, delta, reason) => run('INSERT INTO ledger (guild, user, delta, reason, at) VALUES (?,?,?,?,?)', g, u, delta, reason, Date.now());

/** 잔액 변경은 전부 여기로 지나간다. 잔액이 모자라면 아무것도 바꾸지 않고 던진다. */
export function changeBalance(guild, user, delta, reason) {
  if (!Number.isSafeInteger(delta)) throw new UserError('금액이 올바르지 않습니다.');
  return tx(() => {
    wallet(guild, user);
    const res = run('UPDATE wallets SET balance = balance + ? WHERE guild = ? AND user = ? AND balance + ? >= 0', delta, guild, user, delta);
    if (!res.changes) throw new UserError('잔액이 부족합니다.');
    log(guild, user, delta, reason);
    return wallet(guild, user).balance;
  });
}

export function transfer(guild, from, to, amount, reason = '송금') {
  if (from === to) throw new UserError('자기 자신에게는 보낼 수 없습니다.');
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new UserError('금액은 1 이상이어야 합니다.');
  return tx(() => {
    const left = changeBalance(guild, from, -amount, reason);
    changeBalance(guild, to, amount, reason);
    return left;
  });
}

export function daily(guild, user, now = Date.now()) {
  return tx(() => {
    const w = wallet(guild, user);
    const today = dayKey(now);
    if (w.daily_day === today) throw new UserError('오늘은 이미 출석했습니다. 자정(한국 시간)에 초기화됩니다.');
    const streak = w.daily_day === dayKey(now - 86_400_000) ? w.streak + 1 : 1;
    const s = settings(guild);
    const amount = s.daily + s.streakBonus * Math.min(streak - 1, s.streakCap);
    run('UPDATE wallets SET daily_day = ?, streak = ? WHERE guild = ? AND user = ?', today, streak, guild, user);
    return { amount, streak, balance: changeBalance(guild, user, amount, '출석') };
  });
}

export function checkCooldown(guild, user, column, minutes, now) {
  const ready = wallet(guild, user)[column] + minutes * 60_000;
  if (ready > now) throw new UserError(`아직 준비되지 않았습니다. ${stamp(ready)} 다시 시도하세요.`);
}

export function cooldown(guild, user, column, minutes, now) {
  checkCooldown(guild, user, column, minutes, now);
  run(`UPDATE wallets SET ${column} = ? WHERE guild = ? AND user = ?`, now, guild, user);
}

export function work(guild, user, now = Date.now(), rng = Math.random, rate = 1) {
  return tx(() => {
    const s = settings(guild);
    cooldown(guild, user, 'work_at', s.workCooldown, now);
    const amount = Math.round(randInt(s.workMin, s.workMax, rng) * rate);
    return { amount, balance: changeBalance(guild, user, amount, '일') };
  });
}

export const richest = (g) => all('SELECT user, balance FROM wallets WHERE guild = ? ORDER BY balance DESC, user LIMIT 10', g);
export const history = (g, u) => all('SELECT * FROM ledger WHERE guild = ? AND user = ? ORDER BY id DESC LIMIT 10', g, u);

// ── 캐릭터
export const levelOf = (xp) => Math.floor(Math.sqrt(xp / 50)) + 1;
export const xpFor = (level) => 50 * (level - 1) ** 2;

export const RACES = ['인간', '반암형인', '차원 유랑자'];

// 장 등급제: 숫자가 작을수록 강하고 신장이 가장 높다. 두 레벨마다 한 등급 오른다
export const RANKS = ['10장', '9장', '8장', '7장', '6장', '5장', '4장', '준3장', '3장', '준2장', '2장', '준1장', '1장', '신장'];
export const rankOf = (level) => RANKS[Math.min(Math.floor((level - 1) / 2), RANKS.length - 1)];

// 암형체 등급: 위험도가 11 오를 때마다 한 등급 강해진다
export const UMBRA = ['Talc', 'Gypsum', 'Calcite', 'Fluorite', 'Apatite', 'Orthoclase', 'Quartz', 'Topaz', 'Corundum', 'Nexus'];
const FOES = new Map(WORLD.locations.filter((l) => l.foe).map((l) => [l.name, l.foe]));
export const foeOf = (place) => FOES.get(place.name) ?? `암형체 ${UMBRA[Math.min(Math.floor(place.danger / 11), UMBRA.length - 1)]}`;

export function character(guild, user, other = false) {
  const c = get('SELECT * FROM characters WHERE guild = ? AND user = ?', guild, user);
  if (!c) throw new UserError(other ? '상대에게 캐릭터가 없습니다.' : '캐릭터가 없습니다. `/캐릭터 생성`으로 먼저 만들어 주세요.');
  c.atk = get('SELECT atk FROM weapons WHERE guild = ? AND name = ?', guild, c.weapon)?.atk ?? 1;
  c.level = levelOf(c.xp);
  c.rank = rankOf(c.level);
  c.power = c.atk + c.level * 2;
  c.nextXp = xpFor(c.level + 1);
  c.progress = (c.xp - xpFor(c.level)) / (c.nextXp - xpFor(c.level));
  return c;
}

export function createCharacter(guild, user, { name, weapon, location, race = null, age = null, bio = null, photo = null }) {
  return tx(() => {
    if (get('SELECT 1 x FROM characters WHERE guild = ? AND user = ?', guild, user)) throw new UserError('이미 캐릭터가 있습니다.');
    if (!weapons(guild).some((w) => w.name === weapon && w.starter)) throw new UserError('시작 무기는 목록에서 골라 주세요.');
    if (!locations(guild).some((l) => l.name === location && l.starter)) throw new UserError('시작 지점은 목록에서 골라 주세요.');
    run('INSERT INTO characters (guild, user, name, race, age, bio, weapon, location, photo, created) VALUES (?,?,?,?,?,?,?,?,?,?)',
      guild, user, name, race ?? RACES[0], age, bio, weapon, location, photo, Date.now());
    run('INSERT OR IGNORE INTO inventory VALUES (?,?,?)', guild, user, weapon);
    wallet(guild, user);
    return character(guild, user);
  });
}

export function editCharacter(guild, user, patch) {
  character(guild, user);
  for (const key of ['name', 'race', 'age', 'bio', 'photo']) {
    if (patch[key] != null) run(`UPDATE characters SET ${key} = ? WHERE guild = ? AND user = ?`, patch[key], guild, user);
  }
  return character(guild, user);
}

export function deleteCharacter(guild, user) {
  const c = character(guild, user);
  tx(() => {
    run('DELETE FROM characters WHERE guild = ? AND user = ?', guild, user);
    run('DELETE FROM inventory WHERE guild = ? AND user = ?', guild, user);
  });
  return c;
}

export const inventory = (g, u) => all(
  'SELECT w.* FROM inventory i JOIN weapons w ON w.guild = i.guild AND w.name = i.item WHERE i.guild = ? AND i.user = ? ORDER BY w.atk DESC', g, u);

export function buy(guild, user, name) {
  return tx(() => {
    character(guild, user);
    const w = weapons(guild).find((x) => x.name === name);
    if (!w) throw new UserError('상점에 없는 무기입니다.');
    if (inventory(guild, user).some((x) => x.name === name)) throw new UserError('이미 가지고 있는 무기입니다.');
    const balance = changeBalance(guild, user, -w.price, `구매: ${name}`);
    run('INSERT INTO inventory VALUES (?,?,?)', guild, user, name);
    return { weapon: w, balance };
  });
}

/** 되팔 때 받는 돈. 시작 무기처럼 공짜인 것은 0이라 팔 수 없다. */
export const resale = (guild, w) => Math.floor((w.price * settings(guild).sellRate) / 100);

export function sell(guild, user, name) {
  return tx(() => {
    const c = character(guild, user);
    const w = inventory(guild, user).find((x) => x.name === name);
    if (!w) throw new UserError('가지고 있지 않은 무기입니다.');
    if (c.weapon === name) throw new UserError('들고 있는 무기는 팔 수 없습니다. `/장착`으로 바꿔 든 뒤에 파세요.');
    const amount = resale(guild, w);
    if (!amount) throw new UserError('되팔 수 없는 무기입니다.');
    run('DELETE FROM inventory WHERE guild = ? AND user = ? AND item = ?', guild, user, name);
    return { weapon: w, amount, balance: changeBalance(guild, user, amount, `판매: ${name}`) };
  });
}

export function equip(guild, user, name) {
  character(guild, user);
  if (!inventory(guild, user).some((x) => x.name === name)) throw new UserError('가지고 있지 않은 무기입니다.');
  run('UPDATE characters SET weapon = ? WHERE guild = ? AND user = ?', name, guild, user);
  return character(guild, user);
}

export function travel(guild, user, name) {
  const c = character(guild, user);
  const place = locations(guild).find((l) => l.name === name);
  if (!place) throw new UserError('그런 지역이 없습니다.');
  if (c.location === name) throw new UserError('이미 그곳에 있습니다.');
  run('UPDATE characters SET location = ? WHERE guild = ? AND user = ?', name, guild, user);
  return { character: c, place };
}

export const huntChance = (power, danger) => clamp(0.6 + (power - danger) * 0.03, 0.1, 0.95);

export function hunt(guild, user, now = Date.now(), rng = Math.random) {
  return tx(() => {
    const c = character(guild, user);
    const place = locations(guild).find((l) => l.name === c.location);
    if (!place) throw new UserError('현재 지역이 사라졌습니다. `/이동`으로 옮겨 주세요.');
    const s = settings(guild);
    cooldown(guild, user, 'hunt_at', s.huntCooldown, now);
    const boost = wallet(guild, user).hunt_boost;
    if (boost) run('UPDATE wallets SET hunt_boost = 0 WHERE guild = ? AND user = ?', guild, user);
    const base = huntChance(c.power, place.danger);
    // 시설만으로는 95%를 넘지 못한다. 도구를 쓴 한 번만 100%까지 오른다
    const chance = Math.min(Math.max(base, Math.min(base + bonus(guild, user, 'hunt') / 100, 0.95)) + boost / 100, 1);
    const win = rng() < chance;
    const reward = win ? Math.round(place.reward * (0.7 + rng() * 0.6) * (s.huntReward / 100)) : 0;
    const xp = Math.round((win ? 10 + place.danger : 4) * (s.huntXp / 100) * (1 + bonus(guild, user, 'xp') / 100));
    if (reward) changeBalance(guild, user, reward, `사냥: ${place.name}`);
    run('UPDATE characters SET xp = xp + ? WHERE guild = ? AND user = ?', xp, guild, user);
    return { win, reward, xp, chance, place, foe: foeOf(place), levelUp: levelOf(c.xp + xp) > c.level ? levelOf(c.xp + xp) : 0, character: c };
  });
}

/** 전투력 차이가 승률에 반영되되, 약자에게도 최소 10%는 남긴다. */
export function duel(guild, a, b, bet, rng = Math.random) {
  return tx(() => {
    const [ca, cb] = [character(guild, a), character(guild, b, true)];
    if (bet && (wallet(guild, a).balance < bet || wallet(guild, b).balance < bet)) {
      throw new UserError(`두 사람 모두 ${money(bet)} 이상 가지고 있어야 합니다.`);
    }
    const chance = clamp(0.5 + (ca.power - cb.power) * 0.02, 0.1, 0.9);
    const aWins = rng() < chance;
    const [winner, loser] = aWins ? [ca, cb] : [cb, ca];
    if (bet) transfer(guild, loser.user, winner.user, bet, '결투');
    return { winner, loser, chance: aWins ? chance : 1 - chance };
  });
}
