import { EmbedBuilder, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { CURRENCY, TIME_ZONE } from '../config.js';

/** 사용자에게 그대로 보여줘도 되는 오류 */
export class UserError extends Error {}

export const COLOR = { main: 0xff5a1f, ink: 0x14213d, ok: 0x2f7d5b, danger: 0xc1121f };
export const PERM = PermissionFlagsBits;
export const EPHEMERAL = MessageFlags.Ephemeral;

export const money = (n) => `${Number(n).toLocaleString('ko-KR')} ${CURRENCY}`;
export const stamp = (ms, style = 'R') => `<t:${Math.floor(ms / 1000)}:${style}>`;
export const embed = (title, description, color = COLOR.main) => {
  const e = new EmbedBuilder().setColor(color).setTitle(title.slice(0, 256));
  return description ? e.setDescription(description.slice(0, 4096)) : e;
};

/** 디스코드 글자 수 한도에 맞춰 줄을 통째로 덜어 낸다. */
export function fitRows(rows, limit = 3800, gap = '\n\n') {
  let used = 0;
  const kept = rows.filter((r) => (used += r.length + gap.length) <= limit);
  return kept.join(gap) + (kept.length < rows.length ? `${gap}외 ${rows.length - kept.length}개` : '');
}

export const dayKey = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(ms);
export const randInt = (min, max, rng = Math.random) => Math.floor(rng() * (max - min + 1)) + min;
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export function duration(seconds) {
  if (!seconds) return '--:--';
  const s = Math.floor(seconds);
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  if (!parts[0]) parts.shift();
  return parts.map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':');
}

// 마지막 글자의 받침: 0 없음, 1 있음, 2 ㄹ, null 알 수 없음
function finalSound(word) {
  const ch = word.normalize('NFC').replace(/\s*\([^()]*\)\s*$/, '').replace(/[^\p{L}\p{N}]+$/u, '').slice(-1).toLowerCase();
  if (/[가-힣]/.test(ch)) {
    const tail = (ch.charCodeAt(0) - 0xac00) % 28;
    return tail === 8 ? 2 : Number(tail > 0);
  }
  if (/[0-9]/.test(ch)) return [1, 2, 0, 1, 0, 0, 1, 2, 2, 0][ch]; // 영 일 이 삼 사 오 육 칠 팔 구
  if (/[a-z]/.test(ch)) return ch === 'l' ? 2 : Number('bckmnpt'.includes(ch)); // 영어는 읽는 소리를 어림한다
  return null;
}

const JOSA = { 을: ['을', '를', '을(를)'], 이: ['이', '가', '이(가)'], 은: ['은', '는', '은(는)'], 으로: ['으로', '로', '(으)로'] };
/** 낱말 뒤에 받침에 맞는 조사를 붙인다. josa('베일', '을') → '베일을' */
export function josa(word, kind) {
  const [closed, open, unsure] = JOSA[kind];
  const sound = finalSound(String(word));
  if (sound === null) return word + unsure;
  return word + (sound === 1 || (sound === 2 && kind !== '으로') ? closed : open);
}

export const escapeMd = (text) => String(text).replace(/[\\*_`~|>[\]()#]/g, '\\$&');

export function need(interaction, permission, label) {
  if (!interaction.memberPermissions?.has(permission)) {
    throw new UserError(`이 작업에는 **${label}** 권한이 필요합니다.`);
  }
}

/** 자동완성 응답(최대 25개, 이름 100자 제한) */
export const suggest = (interaction, rows) => {
  const typed = String(interaction.options.getFocused()).toLowerCase();
  return interaction.respond(rows
    .filter((r) => r.name.toLowerCase().includes(typed))
    .slice(0, 25)
    .map((r) => ({ name: r.name.slice(0, 100), value: r.value })));
};
