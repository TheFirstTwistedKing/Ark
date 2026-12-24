import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

const file = process.env.ARK_DB || path.join(DATA_DIR, 'ark.db');
if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });

export const db = new DatabaseSync(file);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS settings (guild TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS wallets (
  guild TEXT, user TEXT, balance INTEGER NOT NULL CHECK (balance >= 0),
  daily_day TEXT, streak INTEGER NOT NULL DEFAULT 0,
  work_at INTEGER NOT NULL DEFAULT 0, hunt_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (guild, user));
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY, guild TEXT, user TEXT, delta INTEGER, reason TEXT, at INTEGER);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger (guild, user, id);
CREATE TABLE IF NOT EXISTS weapons (
  guild TEXT, name TEXT, atk INTEGER, price INTEGER, starter INTEGER, descr TEXT,
  PRIMARY KEY (guild, name));
CREATE TABLE IF NOT EXISTS locations (
  guild TEXT, name TEXT, danger INTEGER, reward INTEGER, starter INTEGER, descr TEXT,
  PRIMARY KEY (guild, name));
CREATE TABLE IF NOT EXISTS characters (
  guild TEXT, user TEXT, name TEXT, age TEXT, bio TEXT, weapon TEXT, location TEXT,
  photo TEXT, xp INTEGER NOT NULL DEFAULT 0, created INTEGER,
  PRIMARY KEY (guild, user));
CREATE TABLE IF NOT EXISTS inventory (
  guild TEXT, user TEXT, item TEXT, PRIMARY KEY (guild, user, item));
CREATE TABLE IF NOT EXISTS warnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, guild TEXT, user TEXT, moderator TEXT, reason TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS polls (
  id INTEGER PRIMARY KEY, guild TEXT, channel TEXT, message TEXT, question TEXT, options TEXT,
  multi INTEGER, ends_at INTEGER, closed INTEGER NOT NULL DEFAULT 0, host TEXT);
CREATE TABLE IF NOT EXISTS poll_votes (
  poll INTEGER, user TEXT, option INTEGER, PRIMARY KEY (poll, user, option));
CREATE TABLE IF NOT EXISTS cups (
  id INTEGER PRIMARY KEY, guild TEXT, channel TEXT, message TEXT, name TEXT, max INTEGER,
  prize INTEGER, status TEXT NOT NULL DEFAULT 'open', host TEXT, winner TEXT);
CREATE TABLE IF NOT EXISTS entrants (
  cup INTEGER, user TEXT, name TEXT, PRIMARY KEY (cup, user));
CREATE TABLE IF NOT EXISTS matches (
  cup INTEGER, round INTEGER, slot INTEGER, p1 TEXT, p2 TEXT, s1 INTEGER, s2 INTEGER, winner TEXT,
  PRIMARY KEY (cup, round, slot));
CREATE TABLE IF NOT EXISTS scores (
  guild TEXT, board TEXT, user TEXT, points INTEGER, PRIMARY KEY (guild, board, user));
`);

// v1.2 이전 DB에는 종족 열이 없다
if (!db.prepare('PRAGMA table_info(characters)').all().some((c) => c.name === 'race')) {
  db.exec("ALTER TABLE characters ADD COLUMN race TEXT NOT NULL DEFAULT '인간'");
}

const cache = new Map();
const prep = (sql) => {
  if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
  return cache.get(sql);
};
export const get = (sql, ...args) => prep(sql).get(...args);
export const all = (sql, ...args) => prep(sql).all(...args);
export const run = (sql, ...args) => prep(sql).run(...args);

let depth = 0;
/** 동기 트랜잭션. 중첩 호출은 바깥 트랜잭션에 합류한다. */
export function tx(fn) {
  if (depth) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    depth--;
  }
}
