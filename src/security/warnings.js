import { all, get, run } from '../db.js';

export const list = (guild, user) => all('SELECT * FROM warnings WHERE guild = ? AND user = ? ORDER BY id DESC', guild, user);
export const cancel = (guild, id) => run('DELETE FROM warnings WHERE guild = ? AND id = ?', guild, id).changes > 0;
export function add(guild, user, moderator, reason) {
  run('INSERT INTO warnings (guild, user, moderator, reason, at) VALUES (?,?,?,?,?)', guild, user, moderator, reason, Date.now());
  return get('SELECT COUNT(*) n FROM warnings WHERE guild = ? AND user = ?', guild, user).n;
}
