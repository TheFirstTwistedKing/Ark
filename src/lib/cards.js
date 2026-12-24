// 카드 이미지: 선박 운항 기록지. 미색 종이, 짙은 남색 잉크, 신호 주황 하나.
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import path from 'node:path';
import { ROOT, CURRENCY } from '../config.js';

const font = (file, name) => GlobalFonts.registerFromPath(path.join(ROOT, 'assets/fonts', file), name);
font('BlackHanSans-Regular.ttf', 'ArkDisplay');
font('IBMPlexSansKR-Regular.ttf', 'ArkText');
font('IBMPlexSansKR-Bold.ttf', 'ArkBold');

const PAPER = '#efe9dc';
const INK = '#14213d';
const MUTED = '#5c6272';
const RULE = '#c3bcab';
const SIGNAL = '#d9420b';
const TEXT = '"ArkText"';
const BOLD = '"ArkBold"';
const DISPLAY = '"ArkDisplay"';

function fit(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  const chars = [...text];
  while (chars.length && ctx.measureText(`${chars.join('')}…`).width > width) chars.pop();
  return `${chars.join('')}…`;
}

function wrap(ctx, text, width, maxLines) {
  const lines = [''];
  for (const ch of text.replace(/\s+/g, ' ')) {
    if (ctx.measureText(lines.at(-1) + ch).width > width) {
      if (lines.length === maxLines) {
        lines[maxLines - 1] = fit(ctx, `${lines.at(-1)}${ch}…`, width);
        break;
      }
      // 단어 중간에서 끊지 않는다. 띄어쓰기가 없는 긴 글자열만 그대로 자른다
      const line = lines.at(-1);
      const cut = ch === ' ' ? -1 : line.lastIndexOf(' ');
      if (cut > 0) lines[lines.length - 1] = line.slice(0, cut);
      lines.push(cut > 0 ? line.slice(cut + 1) + ch : ch.trim());
    } else lines[lines.length - 1] += ch;
  }
  return lines;
}

/** 업로드한 사진을 정사각이 아닌 세로 인물 비율로 잘라 다시 인코딩한다(메타데이터 제거 포함). */
export async function normalizePhoto(buffer) {
  const image = await loadImage(buffer);
  if (!image.width || image.width * image.height > 40_000_000) throw new Error('image size');
  const [w, h] = [720, 960];
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  const scale = Math.max(w / image.width, h / image.height);
  const [dw, dh] = [image.width * scale, image.height * scale];
  // 얼굴이 잘리지 않도록 위쪽을 우선해서 남긴다
  ctx.drawImage(image, (w - dw) / 2, (h - dh) * 0.2, dw, dh);
  return canvas.encode('webp', 88);
}

export async function characterCard(c) {
  const [W, H, PW] = [1200, 720, 480];
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);

  const photo = c.photo ? await loadImage(c.photo).catch(() => null) : null;
  if (photo) {
    const scale = Math.max(PW / photo.width, H / photo.height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, PW, H);
    ctx.clip();
    ctx.drawImage(photo, (PW - photo.width * scale) / 2, (H - photo.height * scale) * 0.2, photo.width * scale, photo.height * scale);
    ctx.restore();
  } else {
    ctx.fillStyle = INK;
    ctx.fillRect(0, 0, PW, H);
    ctx.fillStyle = PAPER;
    ctx.font = `360px ${DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText([...c.name][0], PW / 2, H / 2 + 16);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  const x = PW + 56;
  const width = W - x - 56;
  // 이름이 가장 크게: 칸에 맞을 때까지 줄인다
  let size = 128;
  ctx.fillStyle = INK;
  do ctx.font = `${size}px ${DISPLAY}`; while (ctx.measureText(c.name).width > width && (size -= 4) > 32);
  ctx.fillText(fit(ctx, c.name, width), x - 4, 168);

  ctx.font = `26px ${TEXT}`;
  ctx.fillStyle = MUTED;
  ctx.fillText(fit(ctx, [c.race, c.age, c.location].filter(Boolean).join(', '), width), x, 220);

  const lines = c.bio ? wrap(ctx, c.bio, width, 3) : [];
  ctx.fillStyle = INK;
  lines.forEach((line, i) => ctx.fillText(line, x, 288 + i * 40));

  const rows = [['무기', c.weapon, `공격 ${c.atk}`], ['보유', c.balance.toLocaleString('ko-KR'), CURRENCY], ['레벨', `${c.level} (${c.rank})`, `${c.xp} / ${c.nextXp} XP`]];
  rows.forEach(([label, value, note], i) => {
    const y = 432 + i * 80;
    ctx.fillStyle = RULE;
    ctx.fillRect(x, y, width, 2);
    ctx.fillStyle = MUTED;
    ctx.font = `24px ${TEXT}`;
    ctx.fillText(label, x, y + 52);
    ctx.textAlign = 'right';
    ctx.fillText(note, x + width, y + 52);
    const noteWidth = ctx.measureText(note).width;
    ctx.textAlign = 'left';
    ctx.fillStyle = INK;
    ctx.font = `34px ${BOLD}`;
    ctx.fillText(fit(ctx, value, width - 96 - noteWidth - 16), x + 96, y + 54);
  });
  // 경험치 막대: 카드에서 유일한 주황
  ctx.fillStyle = RULE;
  ctx.fillRect(x, 672, width, 8);
  ctx.fillStyle = SIGNAL;
  ctx.fillRect(x, 672, width * c.progress, 8);
  return canvas.encode('png');
}

const roundLabel = (size) => (size === 2 ? '결승' : size === 4 ? '준결승' : `${size}강`);

/** rounds: [[{ id, p1, p2, s1, s2, winner }]] — p1/p2는 { id, name } 또는 null */
export async function bracketCard(title, rounds, champion) {
  const [COL, GAP, BOX, PAD, TOP] = [264, 56, 72, 56, 176];
  const pitch = 96;
  const H = TOP + Math.max(rounds[0].length, 2) * pitch + PAD;
  const W = PAD * 2 + rounds.length * (COL + GAP) + 256;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = INK;
  ctx.font = `56px ${DISPLAY}`;
  ctx.fillText(fit(ctx, title, W - PAD * 2), PAD, 88);

  const area = H - TOP - PAD;
  const cy = (r, s) => TOP + (area / rounds[r].length) * (s + 0.5);
  rounds.forEach((matches, r) => {
    const x = PAD + r * (COL + GAP);
    ctx.fillStyle = MUTED;
    ctx.font = `20px ${TEXT}`;
    ctx.fillText(roundLabel(matches.length * 2), x, 144);
    matches.forEach((m, s) => {
      const y = cy(r, s) - BOX / 2;
      ctx.fillStyle = INK;
      ctx.fillRect(x, y, 4, BOX);
      ctx.fillStyle = RULE;
      ctx.fillRect(x + 4, y + BOX / 2 - 1, COL - 4, 2);
      [[m.p1, m.s1], [m.p2, m.s2]].forEach(([p, score], i) => {
        const won = p && m.winner === p.id;
        const ty = y + 26 + i * 38;
        ctx.fillStyle = p && (!m.winner || won) ? INK : MUTED;
        ctx.font = `22px ${won ? BOLD : TEXT}`;
        ctx.fillText(fit(ctx, p?.name ?? (r === 0 ? '부전승' : '미정'), COL - 80), x + 20, ty);
        if (score != null) {
          ctx.textAlign = 'right';
          ctx.fillText(String(score), x + COL - 8, ty);
          ctx.textAlign = 'left';
        }
      });
      if (r + 1 < rounds.length) {
        const [x1, xm, x2] = [x + COL, x + COL + GAP / 2, x + COL + GAP];
        const y2 = cy(r + 1, s >> 1);
        ctx.strokeStyle = m.winner ? INK : RULE;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x1, y + BOX / 2);
        ctx.lineTo(xm, y + BOX / 2);
        ctx.lineTo(xm, y2);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    });
  });
  const x = PAD + rounds.length * (COL + GAP);
  const y = cy(rounds.length - 1, 0);
  ctx.fillStyle = MUTED;
  ctx.font = `20px ${TEXT}`;
  ctx.fillText('우승', x, y - 32);
  ctx.fillStyle = champion ? SIGNAL : RULE;
  ctx.font = `44px ${DISPLAY}`;
  ctx.fillText(fit(ctx, champion ?? '미정', W - x - PAD / 2), x, y + 16);
  return canvas.encode('png');
}
