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
  run('INSERT INTO settings VALUES (?, ?) ON CONFLICT (guild) DO UPDATE SET json = excluded.json', guild, JSON.stringify(next));
  cache.set(guild, next);
  return next;
}
