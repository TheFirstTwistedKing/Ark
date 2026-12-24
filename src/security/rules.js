// 디스코드 객체를 모르는 순수 판정 로직
/** 키별로 최근 windowMs 동안의 기록만 유지한다. */
export class Window {
  constructor(windowMs) {
    this.windowMs = windowMs;
    this.map = new Map();
  }

  add(key, value, now = Date.now()) {
    const list = (this.map.get(key) ?? []).filter((x) => x.at > now - this.windowMs);
    list.push({ at: now, value });
    this.map.set(key, list);
    return list.map((x) => x.value);
  }

  clear(key) { this.map.delete(key); }

  sweep(now = Date.now()) {
    for (const [key, list] of this.map) if (list.at(-1).at <= now - this.windowMs) this.map.delete(key);
  }
}

const INVITE = /(?:discord(?:app)?\.com\/invite|discord\.gg)\/[\w-]+/i;
export const hasInvite = (text) => INVITE.test(text);

/** 경고 횟수에 맞는 처벌. 0으로 설정한 단계는 끈다. */
export function penalty(count, { warnTimeout, warnKick, warnBan }) {
  if (warnBan && count >= warnBan) return 'ban';
  if (warnKick && count >= warnKick) return 'kick';
  if (warnTimeout && count >= warnTimeout) return 'timeout';
  return null;
}

export const SPAM = { windowMs: 5000, messages: 7, mentions: 6, repeatWindowMs: 30_000, repeats: 4 };
