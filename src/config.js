import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));

export const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
export const YTDLP_BIN = path.join(ROOT, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
export const TIME_ZONE = 'Asia/Seoul';
export const CURRENCY = 'LEVC';

export const ECONOMY = {
  startBalance: 1000,
  daily: 500,
  streakBonus: 50, // 연속 출석 하루마다 추가
  streakCap: 10,
  work: [120, 320],
  workCooldown: 60 * 60_000,
  huntCooldown: 10 * 60_000,
  maxAmount: 1_000_000_000,
};
