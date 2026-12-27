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
CREATE TABLE IF NOT EXISTS careers (
  guild TEXT, user TEXT, job TEXT, worked INTEGER NOT NULL DEFAULT 0, career INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (guild, user));
CREATE TABLE IF NOT EXISTS bag (
  guild TEXT, user TEXT, item TEXT, n INTEGER NOT NULL CHECK (n >= 0), PRIMARY KEY (guild, user, item));
CREATE TABLE IF NOT EXISTS item_uses (
  guild TEXT, user TEXT, item TEXT, day TEXT, n INTEGER, PRIMARY KEY (guild, user, item));
CREATE TABLE IF NOT EXISTS stocks (
  guild TEXT, name TEXT, price REAL, prev REAL, at INTEGER, news TEXT, news_at INTEGER, PRIMARY KEY (guild, name));
CREATE TABLE IF NOT EXISTS stock_prices (
  guild TEXT, name TEXT, at INTEGER, price REAL, PRIMARY KEY (guild, name, at));
CREATE TABLE IF NOT EXISTS holdings (
  guild TEXT, user TEXT, name TEXT, qty INTEGER NOT NULL CHECK (qty > 0), cost INTEGER, PRIMARY KEY (guild, user, name));
CREATE TABLE IF NOT EXISTS shops (
  guild TEXT, user TEXT, kind TEXT, name TEXT, level INTEGER, at INTEGER, spent INTEGER, PRIMARY KEY (guild, user));
CREATE TABLE IF NOT EXISTS reviews (
  guild TEXT, owner TEXT, user TEXT, stars REAL, PRIMARY KEY (guild, owner, user));
CREATE TABLE IF NOT EXISTS hideouts (
  guild TEXT, user TEXT, kind TEXT, name TEXT, bio TEXT, photo TEXT, open INTEGER NOT NULL DEFAULT 0,
  at INTEGER, spent INTEGER, rested INTEGER NOT NULL DEFAULT 0, rest_day TEXT, PRIMARY KEY (guild, user));
CREATE TABLE IF NOT EXISTS rooms (
  guild TEXT, user TEXT, name TEXT, level INTEGER, spent INTEGER, PRIMARY KEY (guild, user, name));
CREATE TABLE IF NOT EXISTS catalog (
  guild TEXT, kind TEXT, name TEXT, json TEXT NOT NULL, PRIMARY KEY (guild, kind, name));
`);

// 이전 버전에서 만든 DB에 없는 열을 채운다
for (const [table, column, type] of [
  ['characters', 'race', "TEXT NOT NULL DEFAULT '인간'"],
  ['wallets', 'errand_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['wallets', 'hunt_boost', 'INTEGER NOT NULL DEFAULT 0'],
]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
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
