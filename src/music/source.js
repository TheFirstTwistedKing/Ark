import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import ffmpegStatic from 'ffmpeg-static';
import { YTDLP_BIN } from '../config.js';
import { UserError } from '../lib/util.js';

export const ffmpegPath = () => process.env.FFMPEG_PATH || (ffmpegStatic && existsSync(ffmpegStatic) ? ffmpegStatic : 'ffmpeg');
const ytdlpPath = () => process.env.YTDLP_PATH || (existsSync(YTDLP_BIN) ? YTDLP_BIN : 'yt-dlp');

// 임의 주소를 허용하면 서버 내부망으로 요청을 보내게 할 수 있어 허용 목록만 받는다
const HOSTS = ['youtube.com', 'youtu.be', 'soundcloud.com'];
export function toTarget(input) {
  const text = input.trim();
  if (!/^[a-z][a-z\d+.-]*:/i.test(text) || !/^\S+$/.test(text)) return `ytsearch1:${text}`;
  let url;
  try { url = new URL(text); } catch { return `ytsearch1:${text}`; }
  const ok = /^https?:$/.test(url.protocol) && !url.port && !url.username && HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
  if (!ok) throw new UserError('유튜브와 사운드클라우드 주소만 쓸 수 있습니다. 다른 음원은 `/노래 파일`로 올려 주세요.');
  return url.href;
}

const BASE = ['--ignore-config', '--no-playlist', '--no-warnings', '--js-runtimes', `node:${process.execPath}`];

export function lookup(input) {
  const target = toTarget(input);
  return new Promise((resolve, reject) => {
    const child = spawn(ytdlpPath(), [...BASE, '--dump-single-json', '--playlist-items', '1', '--', target], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 45_000 });
    let [out, err] = ['', ''];
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.on('error', (e) => reject(e.code === 'ENOENT'
      ? new UserError('노래 검색 도구가 설치되지 않았습니다. 봇 컴퓨터에서 `npm run setup`을 실행해 주세요.') : e));
    child.on('close', (code) => {
      if (code !== 0) {
        console.error('[음악] yt-dlp:', err.trim().slice(-500));
        return reject(new UserError('노래를 불러오지 못했습니다. 비공개이거나 재생이 막힌 영상일 수 있습니다.'));
      }
      try {
        const json = JSON.parse(out);
        const info = json.entries ? json.entries[0] : json;
        if (!info) return reject(new UserError('검색 결과가 없습니다.'));
        resolve({ type: 'web', title: info.title ?? '제목 없음', url: info.webpage_url, seconds: info.duration ?? 0, image: info.thumbnail ?? null });
      } catch (error) { reject(error); }
    });
  });
}

export function fromAttachment(file) {
  if (!/^(audio|video)\//.test(file.contentType ?? '')) throw new UserError('오디오나 비디오 파일만 재생할 수 있습니다.');
  return { type: 'file', title: file.name, url: file.url, seconds: file.duration ?? 0, image: null };
}

/** 48kHz 스테레오 PCM 스트림을 연다. stop()은 자식 프로세스까지 모두 정리한다. */
export function openStream(track) {
  const web = track.type === 'web';
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', web ? 'pipe:0' : track.url, '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'];
  const ffmpeg = spawn(ffmpegPath(), args, { stdio: [web ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  const children = [ffmpeg];
  const errors = [];
  const watch = (child, name) => {
    child.on('error', (e) => { errors.push(`${name}: ${e.message}`); ffmpeg.stdout.destroy(); });
    child.stderr.on('data', (d) => { if (errors.length < 20) errors.push(`${name}: ${d}`.trim()); });
  };
  watch(ffmpeg, 'ffmpeg');
  if (web) {
    const dl = spawn(ytdlpPath(), [...BASE, '--quiet', '-f', 'bestaudio/best', '-o', '-', '--', track.url], { stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(dl);
    watch(dl, 'yt-dlp');
    ffmpeg.stdin.on('error', () => {}); // 건너뛰기로 끊길 때의 EPIPE
    dl.stdout.on('error', () => {});
    dl.stdout.pipe(ffmpeg.stdin);
  }
  return { stream: ffmpeg.stdout, errors, stop: () => children.forEach((c) => c.kill('SIGKILL')) };
}
