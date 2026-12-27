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
  errandCooldown: 30, // 분

  stock: true,
  stockMinutes: 10, // 가격이 바뀌는 간격
  stockFee: 1, // %
  stockMax: 10_000, // 한 종목에 가질 수 있는 주식 수
  biz: true,
  bizIncome: 100, // %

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

const cache = new Map();

export function settings(guild) {
  if (!cache.has(guild)) {
    const row = get('SELECT json FROM settings WHERE guild = ?', guild);
    cache.set(guild, { ...structuredClone(DEFAULTS), ...(row ? JSON.parse(row.json) : {}) });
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
