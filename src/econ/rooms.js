// 거주지 시설의 효과. 사냥 쪽에서도 쓰므로 rp/service.js를 불러오지 않는다(순환 참조 방지).
import { all } from '../db.js';
import { settings } from '../settings.js';
import * as catalog from './catalog.js';

export const rooms = (guild, user) => all('SELECT name, level, spent FROM rooms WHERE guild = ? AND user = ? ORDER BY rowid', guild, user)
  .map((r) => ({ ...catalog.find(guild, 'rooms', r.name), ...r })).filter((r) => r.effect);

/** 같은 효과의 시설은 더해진다. 거주지 기능을 끈 서버에서는 0이다. */
export const bonus = (guild, user, effect) => (settings(guild).hideout
  ? rooms(guild, user).filter((r) => r.effect === effect).reduce((n, r) => n + r.value * r.level, 0)
  : 0);
