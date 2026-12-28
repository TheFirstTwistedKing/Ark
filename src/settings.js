import { isDeepStrictEqual } from 'node:util';
import { get, run } from './db.js';

export const DEFAULTS = {
  logChannel: null,
  whitelist: [],
  antiRaid: true,
  antiNuke: true,
  antiSpam: true,
  blockInvites: true,
  minAccountDays: 0,
  raidJoins: 10, // 10초 안에 이 인원이 들어오면 레이드로 판단
  nukeActions: 3, // 10초 안에 파괴 행위가 이 횟수면 차단
  warnTimeout: 3,
  warnKick: 5,
  warnBan: 7,
  raidMinutes: 10,
  spamMessages: 7, // 5초 안에
  spamMentions: 6, // 메시지 하나에
  spamRepeats: 4, // 30초 안에
  spamTimeout: 10, // 분
  warnTimeoutMinutes: 60,

  featRp: true,
  featMusic: true,
  featContest: true,

  startBalance: 1000,
  daily: 500,
  streakBonus: 50,
  streakCap: 10,
  workMin: 120,
  workMax: 320,
  workCooldown: 60, // 분
  transfer: true,
  offCommands: [], // 끈 경제 명령어 이름
  sellRate: 50, // 무기를 되팔 때 돌려받는 비율
  itemUses: 3, // 도구 종류마다 하루에
  errandCooldown: 30, // 분
  errandBonus: 2, // 직급 하나당 의뢰 성공률 %p
  jobRanks: ['수습', '정식', '선임', '책임', '총괄'],
  jobEvery: 10, // 이만큼 일할 때마다 승진
  jobBonus: 10, // 직급 하나당 보수 %

  stock: true,
  stockMinutes: 10, // 가격이 바뀌는 간격
  stockFee: 1, // %
  stockMax: 10_000, // 한 종목에 가질 수 있는 주식 수
  stockNews: 2, // 가격이 바뀔 때마다 소식이 나올 확률 %
  biz: true,
  bizIncome: 100, // %
  bizHours: 12, // 정산하지 않으면 이만큼까지만 쌓인다
  bizLevels: 10,
  bizRefund: 30, // 폐업할 때 투자금에서 돌려받는 %
  bizStar: 15, // 별점 1점당 매출 %
  bizEvent: 10, // 정산할 때 좋은 일과 나쁜 일이 각각 생길 확률 %

  hideout: true,
  hideoutRests: 1, // 시설이 없어도 하루에 쉴 수 있는 횟수
  hideoutLevels: 3, // 시설 최대 단계
  hideoutRefund: 70, // 이사, 철거, 처분할 때 돌려받는 %
  hideoutIncome: 100, // %
  hideoutHours: 24, // 수입이 쌓이는 시간

  huntCooldown: 10, // 분
  huntReward: 100, // %
  huntXp: 100, // %
  duel: true,
  maxBet: 1_000_000_000,
  rpChannel: null,

  volume: 50,
  maxQueue: 100,
  idleMinutes: 3,
  aloneMinutes: 1,
  musicWeb: true,
  djRole: null,

  cupMax: 16,
  pollMinutes: 60,
  contestRole: null,

  locks: {}, // 잠근 채널: { 채널ID: 잠그기 전 SendMessages 값 }
};

const RENAMED = { 부동산: '거주지', 은신처: '거주지' };
const cache = new Map();

export function settings(guild) {
  if (!cache.has(guild)) {
    const row = get('SELECT json FROM settings WHERE guild = ?', guild);
    const saved = { ...structuredClone(DEFAULTS), ...(row ? JSON.parse(row.json) : {}) };
    // 이름이 바뀐 명령어를 꺼 둔 서버에서는 새 이름도 꺼진 채로 둔다
    saved.offCommands = [...new Set(saved.offCommands.map((name) => RENAMED[name] ?? name))];
    cache.set(guild, saved);
  }
  return cache.get(guild);
}

export function saveSettings(guild, patch) {
  const next = { ...settings(guild), ...patch };
  // 기본값과 다른 것만 저장해, 나중에 기본값을 바꾸면 손대지 않은 서버에도 반영되게 한다
  const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => !isDeepStrictEqual(v, DEFAULTS[k])));
  run('INSERT INTO settings VALUES (?, ?) ON CONFLICT (guild) DO UPDATE SET json = excluded.json', guild, JSON.stringify(changed));
  cache.set(guild, next);
  return next;
}
