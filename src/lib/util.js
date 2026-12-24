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
