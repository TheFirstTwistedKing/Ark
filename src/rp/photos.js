import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import { normalizePhoto } from '../lib/cards.js';
import { UserError } from '../lib/util.js';

const DIR = path.join(DATA_DIR, 'photos');
const HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const MAX = 8 * 1024 * 1024;

export const photoPath = (name) => (name ? path.join(DIR, name) : null);

/** 디스코드 첨부 링크는 만료되므로 파일로 저장한다. */
export async function savePhoto(attachment) {
  if (!attachment) return null;
  if (!/^image\/(png|jpeg|webp|gif)/.test(attachment.contentType ?? '')) throw new UserError('사진은 PNG, JPG, WEBP, GIF만 쓸 수 있습니다.');
  if (attachment.size > MAX) throw new UserError('사진은 8MB 이하여야 합니다.');
  if (!HOSTS.has(new URL(attachment.url).hostname)) throw new UserError('디스코드에 올린 사진만 쓸 수 있습니다.');
  const res = await fetch(attachment.url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new UserError('사진을 내려받지 못했습니다. 다시 올려 주세요.');
  let webp;
  try {
    webp = await normalizePhoto(Buffer.from(await res.arrayBuffer()));
  } catch {
    throw new UserError('사진을 읽지 못했습니다. 다른 파일로 시도해 주세요.');
  }
  await mkdir(DIR, { recursive: true });
  const name = `${randomUUID()}.webp`;
  await writeFile(path.join(DIR, name), webp);
  return name;
}

export const removePhoto = (name) => (name ? unlink(photoPath(name)).catch(() => {}) : null);
