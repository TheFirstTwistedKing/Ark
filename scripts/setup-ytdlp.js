// 공식 GitHub 릴리스에서 yt-dlp를 받아 SHA-256을 확인한 뒤 bin/에 둔다. 다시 실행하면 최신판으로 갱신된다.
import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { YTDLP_BIN } from '../src/config.js';

const BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
const asset = {
  'win32-x64': 'yt-dlp.exe', 'win32-arm64': 'yt-dlp_arm64.exe',
  'darwin-x64': 'yt-dlp_macos', 'darwin-arm64': 'yt-dlp_macos',
  'linux-x64': 'yt-dlp_linux', 'linux-arm64': 'yt-dlp_linux_aarch64',
}[`${process.platform}-${process.arch}`];
if (!asset) throw new Error(`지원하지 않는 환경입니다: ${process.platform}-${process.arch}. YTDLP_PATH를 직접 지정하세요.`);

const download = async (name) => {
  const res = await fetch(`${BASE}/${name}`);
  if (!res.ok) throw new Error(`${name} 다운로드 실패: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
};
const [binary, sums] = await Promise.all([download(asset), download('SHA2-256SUMS')]);
const expected = sums.toString().split('\n').map((l) => l.trim().split(/\s+/)).find(([, n]) => n === asset)?.[0];
if (!expected || createHash('sha256').update(binary).digest('hex') !== expected) throw new Error('체크섬이 일치하지 않아 설치를 중단했습니다.');
await mkdir(path.dirname(YTDLP_BIN), { recursive: true });
await writeFile(`${YTDLP_BIN}.tmp`, binary, { mode: 0o755 });
await rename(`${YTDLP_BIN}.tmp`, YTDLP_BIN);
console.log(`yt-dlp 설치 완료: ${YTDLP_BIN}`);
