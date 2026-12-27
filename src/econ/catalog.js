// 서버마다 바꿀 수 있는 경제 항목. data.json이 기본값이고, 바꾼 것만 DB에 덮어쓴다(json이 null이면 지운 기본 항목).
import { readFileSync } from 'node:fs';
import { all, run, tx } from '../db.js';
import { MAX_AMOUNT } from '../config.js';
import { UserError, josa, money } from '../lib/util.js';

const DATA = JSON.parse(readFileSync(new URL('./data.json', import.meta.url), 'utf8'));
const num = (n) => n.toLocaleString('ko-KR');

// ── 입력 칸. show는 저장된 값을 글자로, parse는 글자를 저장할 값들로 바꾼다
function toNumber(text, label, min, max, decimals = 0) {
  const clean = text.replace(/[,\s%]/g, '');
  const n = Number(clean);
  if (!/^\d+(\.\d+)?$/.test(clean) || n < min || n > max || Number(n.toFixed(decimals)) !== n) {
    throw new UserError(`${label}: ${num(min)}에서 ${num(max)} 사이의 ${decimals ? `숫자(소수점 ${decimals}자리까지)` : '정수'}를 입력해 주세요.`);
  }
  return n;
}
const number = (key, label, min, max, { decimals = 0, scale = 1 } = {}) => ({
  id: key, label, max: 15, hint: `${num(min)}에서 ${num(max)}`,
  show: (x) => String(Number((x[key] * scale).toFixed(decimals))),
  parse: (t) => ({ [key]: Number((toNumber(t, label, min, max, decimals) / scale).toFixed(6)) }),
});
const text = (key, label, max = 100) => ({
  id: key, label, max, show: (x) => x[key],
  parse(t) {
    if (!t) throw new UserError(`${josa(label, '을')} 입력해 주세요.`);
    return { [key]: t };
  },
});
const lines = (t) => t.split('\n').map((x) => x.trim()).filter(Boolean);
const news = {
  id: 'news', label: '소식 두 줄', hint: '첫 줄은 좋은 소식, 둘째 줄은 나쁜 소식', max: 210, long: true,
  show: (x) => `${x.up}\n${x.down}`,
  parse(t) {
    const [up, down, extra] = lines(t);
    if (!down || extra) throw new UserError('소식은 좋은 소식과 나쁜 소식을 한 줄씩, 두 줄로 적어 주세요.');
    return { up: up.slice(0, 100), down: down.slice(0, 100) };
  },
};
const pair = (t, label) => {
  const parts = t.split(/[~,]/);
  if (parts.length > 2) throw new UserError(`${label}: 값을 두 개까지만 적어 주세요.`);
  return parts;
};

export const EFFECTS = { work: '일하기 대기', hunt: '사냥 대기', errand: '의뢰 대기', boost: '사냥 성공률', xp: '경험치', none: '없음' };
export const ROOM_EFFECTS = { rest: '휴식 횟수', work: '일하기 보수', errand: '의뢰 성공률', hunt: '사냥 성공률', xp: '사냥 경험치', income: '시간당 수입' };
const ROOM_MAX = { rest: 10, work: 1000, errand: 50, hunt: 50, xp: 1000, income: 10_000_000 };
const effectFields = (names, hint) => [
  { id: 'effect', label: '효과', hint: `${Object.values(names).join(', ')} 중 하나`, max: 10, show: (x) => names[x.effect],
    parse(t) {
      const effect = Object.keys(names).find((k) => names[k].replace(/\s/g, '') === t.replace(/\s/g, ''));
      if (!effect) throw new UserError(`효과는 ${Object.values(names).join(', ')} 중 하나를 적어 주세요.`);
      return { effect };
    } },
  { id: 'value', label: '효과 크기', hint, max: 10, show: (x) => String(x.value ?? 0), parse: (t) => ({ value: toNumber(t, '효과 크기', 0, 1_000_000) }) },
];

const pay = ([low, high]) => (low === high ? `보수 ${low}%` : `보수 ${low}~${high}%`);
export const KINDS = {
  jobs: {
    label: '직업', max: 20, sort: (a, b) => a.career - b.career, line: (x) => `${pay(x.pay)}, 경력 ${x.career}회부터`,
    fields: [
      { id: 'pay', label: '일하기 보수 배율 (%)', hint: '하나만 적으면 고정, 60~170처럼 적으면 그 사이에서 무작위', max: 15, show: (x) => (x.pay[0] === x.pay[1] ? String(x.pay[0]) : x.pay.join('~')),
        parse(t) {
          const [low, high = low] = pair(t, '보수 배율').map((n) => toNumber(n, '보수 배율', 0, 10_000));
          if (low > high) throw new UserError('보수 배율은 작은 값을 앞에 적어 주세요.');
          return { pay: [low, high] };
        } },
      { id: 'career', label: '필요 경력, 의뢰 성공률 보너스', hint: '25, 10처럼 쉼표로 나눠 적으면 경력 25회부터, 의뢰 성공률 +10%p', max: 15, show: (x) => `${x.career}, ${x.errand}`,
        parse(t) {
          const [career, errand = '0'] = pair(t, '필요 경력과 보너스');
          return { career: toNumber(career, '필요 경력', 0, 100_000), errand: toNumber(errand, '의뢰 성공률 보너스', 0, 100) };
        } },
      text('descr', '설명'), text('line', '일했을 때 나오는 말', 150),
    ],
  },
  errands: {
    label: '의뢰', max: 5, nameMax: 12, sort: (a, b) => b.chance - a.chance, line: (x) => `성공 ${x.chance}%, 보수 ${x.pay}배`,
    fields: [
      number('chance', '성공률 (%)', 1, 100), number('pay', '보수 (일하기 평균 보상의 몇 배)', 0.1, 100, { decimals: 1 }),
      { id: 'titles', label: '의뢰 내용', hint: '한 줄에 하나씩, 20줄까지. 이 중 하나가 무작위로 나옵니다', max: 1020, long: true, show: (x) => x.titles.join('\n'),
        parse(t) {
          const titles = lines(t);
          if (!titles.length || titles.length > 20 || titles.some((x) => x.length > 50)) throw new UserError('의뢰 내용은 한 줄에 50자까지, 1줄에서 20줄까지 적어 주세요.');
          return { titles };
        } },
    ],
  },
  items: {
    label: '도구', max: 20, sort: (a, b) => a.price - b.price, line: (x) => `${money(x.price)}, 효과 ${EFFECTS[x.effect]}${x.value ? ` ${num(x.value)}` : ''}`,
    fields: [number('price', '가격 (LEVC)', 0, MAX_AMOUNT), ...effectFields(EFFECTS, '사냥 성공률(%p)과 경험치에만 쓰입니다. 나머지는 0'), text('descr', '설명')],
    check(x) {
      if (x.effect === 'boost' && (x.value < 1 || x.value > 100)) throw new UserError('사냥 성공률의 효과 크기는 1에서 100까지입니다.');
      if (x.effect === 'xp' && x.value < 1) throw new UserError('경험치의 효과 크기는 1 이상이어야 합니다.');
      return ['boost', 'xp'].includes(x.effect) ? x : { ...x, value: 0 };
    },
  },
  stocks: {
    label: '종목', max: 20, sort: (a, b) => b.base - a.base, line: (x) => `기준가 ${money(x.base)}, 변동폭 ${Number((x.sigma * 100).toFixed(1))}%`,
    fields: [number('base', '기준가 (LEVC)', 10, 1_000_000), number('sigma', '한 번에 움직이는 정도 (%)', 0.1, 20, { decimals: 1, scale: 100 }), text('descr', '설명'), news],
  },
  shops: {
    label: '업종', max: 20, sort: (a, b) => a.price - b.price, line: (x) => `개업 ${money(x.price)}, 시간당 ${money(x.rate)}`,
    fields: [number('price', '개업 비용 (LEVC)', 0, MAX_AMOUNT), number('rate', '시간당 매출 (LEVC)', 0, 10_000_000), text('descr', '설명'), news],
  },
  hideouts: {
    label: '은신처', max: 20, sort: (a, b) => a.price - b.price, line: (x) => `${money(x.price)}, 시설 ${x.slots}칸`,
    fields: [number('price', '가격 (LEVC)', 0, MAX_AMOUNT), number('slots', '시설 칸 수', 1, 8), text('descr', '설명')],
  },
  rooms: {
    label: '시설', max: 20, sort: (a, b) => a.price - b.price, line: (x) => `${money(x.price)}, ${ROOM_EFFECTS[x.effect]} ${num(x.value)}`,
    fields: [number('price', '1단계 비용 (LEVC, 2단계는 두 배)', 0, MAX_AMOUNT), ...effectFields(ROOM_EFFECTS, '단계마다 더해지는 크기. 휴식은 회, 수입은 LEVC, 나머지는 %'), text('descr', '설명')],
    check(x) {
      if (x.value < 1 || x.value > ROOM_MAX[x.effect]) throw new UserError(`${ROOM_EFFECTS[x.effect]}의 효과 크기는 1에서 ${num(ROOM_MAX[x.effect])}까지입니다.`);
      return x;
    },
  },
};

const isDefault = (kind, name) => DATA[kind].some((x) => x.name === name);
export function list(guild, kind) {
  const changed = new Map(all('SELECT name, json FROM catalog WHERE guild = ? AND kind = ?', guild, kind).map((r) => [r.name, JSON.parse(r.json)]));
  const base = DATA[kind].filter((x) => !changed.has(x.name));
  return [...base, ...[...changed.values()].filter(Boolean)].sort((a, b) => KINDS[kind].sort(a, b) || a.name.localeCompare(b.name, 'ko'));
}
export const find = (guild, kind, name) => list(guild, kind).find((x) => x.name === name);
export function pick(guild, kind, name) {
  const found = find(guild, kind, name);
  if (!found) throw new UserError(`그런 ${josa(KINDS[kind].label, '이')} 없습니다. 목록에서 골라 주세요.`);
  return found;
}
/** 직접 추가했거나 이름을 바꾼 항목 */
export const custom = (guild, kind) => list(guild, kind).filter((x) => !isDefault(kind, x.name));

/** 입력 칸의 글자를 읽어 저장할 항목을 만든다. 틀리면 아무것도 저장하지 않고 던진다. */
export function parse(kind, get) {
  const k = KINDS[kind];
  const name = get('name').trim();
  if (!name) throw new UserError('이름을 입력해 주세요.');
  const item = Object.assign({ name }, ...k.fields.map((f) => f.parse(get(f.id).trim())));
  return k.check ? k.check(item) : item;
}

const put = (guild, kind, name, item) => run('INSERT OR REPLACE INTO catalog VALUES (?,?,?,?)', guild, kind, name, JSON.stringify(item));
const drop = (guild, kind, name) => (isDefault(kind, name) ? put(guild, kind, name, null) : run('DELETE FROM catalog WHERE guild = ? AND kind = ? AND name = ?', guild, kind, name));

// 이름을 바꾸면 유저가 가진 것도 따라간다
const OWNED = {
  jobs: [['careers', 'job']], errands: [], items: [['bag', 'item'], ['item_uses', 'item']],
  stocks: [['stocks', 'name'], ['stock_prices', 'name'], ['holdings', 'name']], shops: [['shops', 'kind']], hideouts: [['hideouts', 'kind']], rooms: [['rooms', 'name']],
};

export function save(guild, kind, original, item) {
  const { label, max } = KINDS[kind];
  return tx(() => {
    if (original) pick(guild, kind, original);
    else if (list(guild, kind).length >= max) throw new UserError(`${josa(label, '은')} ${max}개까지 만들 수 있습니다.`);
    if (item.name !== original && find(guild, kind, item.name)) throw new UserError('같은 이름이 이미 있습니다.');
    if (original && original !== item.name) {
      drop(guild, kind, original);
      for (const [table, column] of OWNED[kind]) run(`UPDATE ${table} SET ${column} = ? WHERE guild = ? AND ${column} = ?`, item.name, guild, original);
    }
    put(guild, kind, item.name, item);
  });
}

/** 목록에서만 뺀다. 유저가 가진 것을 정리하는 일은 service.js의 removeEntry가 맡는다. */
export const remove = drop;
export const restore = (guild, kind) => run('DELETE FROM catalog WHERE guild = ? AND kind = ?', guild, kind);
