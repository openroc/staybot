import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import config from './config.js';

const COLLECTIONS = [
  'properties',
  'knowledge',
  'bookings',
  'conversations',
  'messages',
  'tasks',
  'invoices',
  'reminders',
  'payments',
  'settings',
];

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function fileFor(name) {
  return path.join(config.dataDir, `${name}.json`);
}

function readCollection(name) {
  const file = fileFor(name);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.items)) return parsed.items;
    return [];
  } catch {
    return [];
  }
}

function writeCollection(name, items) {
  ensureDir(config.dataDir);
  const file = fileFor(name);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(items, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * Tiny embedded document store. Each collection is a JSON array persisted as one file.
 * Good enough for a single-property/ small-portfolio operator; swap for Postgres later.
 */
export const db = {
  collection(name) {
    return {
      name,
      all() {
        return readCollection(name);
      },
      find(predicate) {
        return readCollection(name).filter(predicate);
      },
      findOne(predicate) {
        return readCollection(name).find(predicate) || null;
      },
      byId(id) {
        return readCollection(name).find((item) => item.id === id) || null;
      },
      insert(item) {
        const items = readCollection(name);
        const record = { id: item.id || crypto.randomUUID(), ...item };
        items.push(record);
        writeCollection(name, items);
        return record;
      },
      insertMany(items) {
        const all = readCollection(name);
        const stamped = items.map((item) => ({ id: item.id || crypto.randomUUID(), ...item }));
        all.push(...stamped);
        writeCollection(name, all);
        return stamped;
      },
      update(id, patch) {
        const items = readCollection(name);
        const index = items.findIndex((item) => item.id === id);
        if (index === -1) return null;
        items[index] = { ...items[index], ...patch, id };
        writeCollection(name, items);
        return items[index];
      },
      remove(id) {
        const items = readCollection(name);
        const next = items.filter((item) => item.id !== id);
        writeCollection(name, next);
        return next.length !== items.length;
      },
      replaceAll(items) {
        writeCollection(name, items);
        return items;
      },
    };
  },
};

export const collections = Object.fromEntries(COLLECTIONS.map((name) => [name, db.collection(name)]));

export function initDb() {
  ensureDir(config.dataDir);
  for (const name of COLLECTIONS) {
    const file = fileFor(name);
    if (!fs.existsSync(file)) writeCollection(name, []);
  }
}

export function uid(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export default db;
