import { all, get, run, tx } from '../db.js';
import { UserError, randInt } from '../lib/util.js';
import { changeBalance } from '../rp/service.js';

// ── 토너먼트 (싱글 엘리미네이션)
/** 표준 시드 배치. 부전승이 상위 시드에만 가고 서로 만나지 않는다. */
export function seedOrder(size) {
  let order = [1];
  while (order.length < size) order = order.flatMap((s) => [s, order.length * 2 + 1 - s]);
  return order;
}

export const cup = (id) => get('SELECT * FROM cups WHERE id = ?', id);
export const entrants = (id) => all('SELECT * FROM entrants WHERE cup = ? ORDER BY rowid', id);
export const matches = (id) => all('SELECT * FROM matches WHERE cup = ? ORDER BY round, slot', id);

export function activeCup(guild, channel) {
  const c = get("SELECT * FROM cups WHERE guild = ? AND channel = ? AND status IN ('open', 'live')", guild, channel);
  if (!c) throw new UserError('이 채널에서 진행 중인 대회가 없습니다.');
  return c;
}

export function createCup({ guild, channel, name, max, prize, host }) {
  if (get("SELECT 1 x FROM cups WHERE guild = ? AND channel = ? AND status IN ('open', 'live')", guild, channel)) {
    throw new UserError('이 채널에 이미 진행 중인 대회가 있습니다.');
  }
  const { lastInsertRowid } = run('INSERT INTO cups (guild, channel, name, max, prize, host) VALUES (?,?,?,?,?,?)', guild, channel, name, max, prize, host);
  return cup(Number(lastInsertRowid));
}
export const setCupMessage = (id, message) => run('UPDATE cups SET message = ? WHERE id = ?', message, id);
export const cancelCup = (id) => run("UPDATE cups SET status = 'cancelled' WHERE id = ?", id);

export function joinCup(id, user, name) {
  const c = cup(id);
  if (c?.status !== 'open') throw new UserError('참가 신청이 끝난 대회입니다.');
  const list = entrants(id);
  if (list.some((e) => e.user === user)) throw new UserError('이미 참가했습니다.');
  if (list.length >= c.max) throw new UserError('정원이 찼습니다.');
  run('INSERT INTO entrants VALUES (?,?,?)', id, user, name);
}
export function leaveCup(id, user) {
  if (cup(id)?.status !== 'open') throw new UserError('대회가 시작되어 빠질 수 없습니다.');
  if (!run('DELETE FROM entrants WHERE cup = ? AND user = ?', id, user).changes) throw new UserError('참가자가 아닙니다.');
}

export function startCup(id, rng = Math.random) {
  return tx(() => {
    const players = entrants(id).map((e) => e.user);
    if (cup(id).status !== 'open') throw new UserError('이미 시작한 대회입니다.');
    if (players.length < 2) throw new UserError('참가자가 2명 이상이어야 합니다.');
    for (let i = players.length - 1; i > 0; i--) {
      const j = randInt(0, i, rng);
      [players[i], players[j]] = [players[j], players[i]];
    }
    const size = 2 ** Math.ceil(Math.log2(players.length));
    const slots = seedOrder(size).map((seed) => players[seed - 1] ?? null);
    for (let round = 0, n = size / 2; n >= 1; round++, n /= 2) {
      for (let slot = 0; slot < n; slot++) {
        const [p1, p2] = round ? [null, null] : [slots[slot * 2], slots[slot * 2 + 1]];
        run('INSERT INTO matches (cup, round, slot, p1, p2) VALUES (?,?,?,?,?)', id, round, slot, p1, p2);
      }
    }
    run("UPDATE cups SET status = 'live' WHERE id = ?", id);
    for (const m of matches(id).filter((x) => x.round === 0 && !(x.p1 && x.p2))) advance(m, m.p1 ?? m.p2);
  });
}

function advance(m, winner) {
  run('UPDATE matches SET winner = ? WHERE cup = ? AND round = ? AND slot = ?', winner, m.cup, m.round, m.slot);
  const side = m.slot % 2 ? 'p2' : 'p1';
  return run(`UPDATE matches SET ${side} = ? WHERE cup = ? AND round = ? AND slot = ?`, winner, m.cup, m.round + 1, m.slot >> 1).changes > 0;
}

/** 결과 기록. 다음 경기가 끝나기 전까지는 같은 경기를 다시 입력해 고칠 수 있다. */
export function reportMatch(id, round, slot, s1, s2) {
  return tx(() => {
    const c = cup(id);
    if (c.status !== 'live') throw new UserError('진행 중인 대회가 아닙니다.');
    const m = get('SELECT * FROM matches WHERE cup = ? AND round = ? AND slot = ?', id, round, slot);
    if (!m) throw new UserError('그런 경기가 없습니다.');
    if (!m.p1 || !m.p2) throw new UserError('두 선수가 모두 정해진 경기만 기록할 수 있습니다.');
    if (s1 === s2) throw new UserError('동점은 기록할 수 없습니다. 승자를 정해 주세요.');
    if (get('SELECT winner FROM matches WHERE cup = ? AND round = ? AND slot = ?', id, round + 1, slot >> 1)?.winner) {
      throw new UserError('다음 경기 결과가 이미 있어 고칠 수 없습니다.');
    }
    run('UPDATE matches SET s1 = ?, s2 = ? WHERE cup = ? AND round = ? AND slot = ?', s1, s2, id, round, slot);
    const winner = s1 > s2 ? m.p1 : m.p2;
    const final = !advance(m, winner);
    if (final) {
      run("UPDATE cups SET status = 'done', winner = ? WHERE id = ?", winner, id);
      if (c.prize) changeBalance(c.guild, winner, c.prize, `우승 상금: ${c.name}`);
    }
    return { winner, final };
  });
}

/** 대진표 그림에 넣을 모양으로 바꾼다. */
export function bracket(id) {
  const names = new Map(entrants(id).map((e) => [e.user, { id: e.user, name: e.name }]));
  const rounds = [];
  for (const m of matches(id)) (rounds[m.round] ??= []).push({ ...m, p1: names.get(m.p1) ?? null, p2: names.get(m.p2) ?? null });
  return { rounds, champion: names.get(cup(id).winner)?.name ?? null };
}

// ── 투표
const hydrate = (p) => p && { ...p, options: JSON.parse(p.options) };
export const poll = (id) => hydrate(get('SELECT * FROM polls WHERE id = ?', id));
export const duePolls = (now = Date.now()) => all('SELECT * FROM polls WHERE closed = 0 AND ends_at <= ?', now).map(hydrate);
export const setPollMessage = (id, message) => run('UPDATE polls SET message = ? WHERE id = ?', message, id);
export const closePoll = (id) => run('UPDATE polls SET closed = 1 WHERE id = ? AND closed = 0', id).changes > 0;

export function createPoll({ guild, channel, question, options, multi, endsAt, host }) {
  const { lastInsertRowid } = run('INSERT INTO polls (guild, channel, question, options, multi, ends_at, host) VALUES (?,?,?,?,?,?,?)',
    guild, channel, question, JSON.stringify(options), Number(multi), endsAt, host);
  return poll(Number(lastInsertRowid));
}

/** 같은 항목을 다시 누르면 취소, 단일 투표에서 다른 항목을 누르면 옮긴다. */
export function vote(id, user, option, now = Date.now()) {
  return tx(() => {
    const p = poll(id);
    if (!p || p.closed || p.ends_at <= now) throw new UserError('끝난 투표입니다.');
    if (!p.options[option]) throw new UserError('그런 항목이 없습니다.');
    const removed = run('DELETE FROM poll_votes WHERE poll = ? AND user = ? AND option = ?', id, user, option).changes;
    if (removed) return p;
    if (!p.multi) run('DELETE FROM poll_votes WHERE poll = ? AND user = ?', id, user);
    run('INSERT INTO poll_votes VALUES (?,?,?)', id, user, option);
    return p;
  });
}

export function tally(id) {
  const counts = poll(id).options.map(() => 0);
  for (const r of all('SELECT option, COUNT(*) n FROM poll_votes WHERE poll = ? GROUP BY option', id)) counts[r.option] = r.n;
  return { counts, voters: get('SELECT COUNT(DISTINCT user) n FROM poll_votes WHERE poll = ?', id).n };
}

// ── 점수판
export const boards = (guild) => all('SELECT DISTINCT board FROM scores WHERE guild = ? ORDER BY board', guild).map((r) => r.board);
export const ranking = (guild, board) => all('SELECT user, points, RANK() OVER (ORDER BY points DESC) place FROM scores WHERE guild = ? AND board = ? ORDER BY points DESC, user LIMIT 20', guild, board);
export const resetBoard = (guild, board) => run('DELETE FROM scores WHERE guild = ? AND board = ?', guild, board).changes;
export function addScore(guild, board, user, points) {
  return get('INSERT INTO scores VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET points = points + excluded.points RETURNING points', guild, board, user, points).points;
}
