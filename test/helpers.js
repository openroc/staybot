import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

/**
 * Every test file gets its own data directory so the suites never share state.
 * Must be called before importing src/ modules (config reads env at import time).
 */
export function useTempDataDir() {
  const dir = path.join(os.tmpdir(), `staybot-test-${randomUUID()}`);
  process.env.DATA_DIR = dir;
  return dir;
}

export async function loadApp() {
  useTempDataDir();
  const store = await import('../src/store.js');
  store.initDb();
  const chatbot = await import('../src/modules/chatbot.js');
  const scheduling = await import('../src/modules/scheduling.js');
  const accounting = await import('../src/modules/accounting.js');
  const airbnb = await import('../src/modules/airbnb.js');
  const nlu = await import('../src/nlu.js');
  const retrieval = await import('../src/retrieval.js');
  return { store, chatbot, scheduling, accounting, airbnb, nlu, retrieval };
}

export function makeProperty(id, overrides = {}) {
  return {
    id,
    name: overrides.name || 'Test Apartment',
    checkInTime: '15:00',
    checkOutTime: '11:00',
    cleaningFee: 80,
    petPolicy: 'no_pets',
    wifiNetwork: 'TestNet',
    wifiPassword: 'test-pass-123',
    ...overrides,
  };
}
