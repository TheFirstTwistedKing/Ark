import { randInt } from '../lib/util.js';

export const MAX_QUEUE = 100;

/** 재생 순서만 담당한다. 음성 연결과 무관해 따로 테스트할 수 있다. */
export class Queue {
  constructor() {
    this.items = [];
    this.current = null;
    this.loop = 'off'; // off | one | all
  }

  add(track) {
    if (this.items.length >= MAX_QUEUE) return false;
    this.items.push(track);
    return true;
  }

  /** forced: 건너뛰기나 재생 실패. 한 곡 반복 중이어도 다음 곡으로 넘어간다. failed면 되돌려 넣지 않는다. */
  next({ forced = false, failed = false } = {}) {
    if (this.current && !failed) {
      if (this.loop === 'one' && !forced) return this.current;
      if (this.loop === 'all') this.items.push(this.current);
    }
    this.current = this.items.shift() ?? null;
    return this.current;
  }

  shuffle(rng = Math.random) {
    for (let i = this.items.length - 1; i > 0; i--) {
      const j = randInt(0, i, rng);
      [this.items[i], this.items[j]] = [this.items[j], this.items[i]];
    }
  }

  clear() { this.items = []; this.current = null; }
}
