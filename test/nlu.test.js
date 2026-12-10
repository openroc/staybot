import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, makeProperty } from './helpers.js';

const app = await loadApp();
const { nlu, retrieval, store } = app;

test('detects wifi intent and extracts the property hint', () => {
  const result = nlu.detectIntent('What is the wifi password?');
  assert.equal(result.intent, 'wifi');
  assert.ok(result.confidence > 0.3);
});

test('detects emergency intent with high confidence', () => {
  const result = nlu.detectIntent('There is a gas leak, this is an emergency!');
  assert.equal(result.intent, 'emergency');
  assert.ok(result.confidence > 0.5);
});

test('detects refund and complaint separately', () => {
  assert.equal(nlu.detectIntent('I would like a refund please').intent, 'refund');
  assert.equal(nlu.detectIntent('The room was dirty, this is unacceptable').intent, 'complaint');
});

test('detects accounting follow-up intent for host questions', () => {
  const result = nlu.detectIntent('who owes me money right now?');
  assert.equal(result.intent, 'accounting_followup');
});

test('sentiment detection flags negative messages', () => {
  assert.equal(nlu.detectSentiment('This is terrible and unacceptable'), 'negative');
  assert.equal(nlu.detectSentiment('thanks, it was perfect'), 'positive');
  assert.equal(nlu.detectSentiment('what time is check out'), 'neutral');
});

test('retrieval finds the right FAQ entry for a wifi question', () => {
  store.collections.properties.insert(makeProperty('prop_a', { name: 'Seaside Flat' }));
  store.collections.knowledge.insert({
    id: 'k1',
    propertyId: 'prop_a',
    question: 'What is the wifi network and password at the Seaside flat?',
    answer: 'Network: TestNet - Password: test-pass-123',
    tags: ['wifi', 'password'],
    intent: 'wifi',
  });

  const results = retrieval.searchKnowledge('wifi password', { propertyId: 'prop_a' });
  assert.ok(results.length > 0);
  assert.equal(results[0].id, 'k1');
  assert.ok(results[0].score > 0.3);
});

test('extraction finds a date and a guest count', () => {
  const entities = nlu.extractEntities('I want to book for 3 guests on 2026-12-20');
  assert.equal(entities.guests, 3);
  assert.equal(entities.date, '2026-12-20');
});

test('extraction finds the check-out date of a range', () => {
  const range = nlu.extractEntities('Is the apartment available from 2026-12-21 to 2026-12-23?');
  assert.equal(range.date, '2026-12-21');
  assert.equal(range.checkOut, '2026-12-23');
});

test('a dash separated range is understood as well', () => {
  const range = nlu.extractEntities('we want to stay 2026-12-21 - 2026-12-23');
  assert.equal(range.date, '2026-12-21');
  assert.equal(range.checkOut, '2026-12-23');
});

test('a check-in / check-out phrasing is understood as a range', () => {
  const range = nlu.extractEntities('check-in 2026-12-21 and check-out 2026-12-23');
  assert.equal(range.date, '2026-12-21');
  assert.equal(range.checkOut, '2026-12-23');
});

test('two unrelated dates are not treated as a stay range', () => {
  const entities = nlu.extractEntities('I stayed on 2026-12-21 with 3 guests and left on 2026-12-23');
  assert.equal(entities.date, '2026-12-21');
  assert.equal(entities.checkOut, undefined);
});

test('a single date never produces a check-out date', () => {
  const entities = nlu.extractEntities('is it free on 2026-12-22?');
  assert.equal(entities.date, '2026-12-22');
  assert.equal(entities.checkOut, undefined);
});

test('a text date with an explicit year is normalised to ISO', () => {
  const entities = nlu.extractEntities('available from December 21, 2026 to December 23, 2026');
  assert.equal(entities.date, '2026-12-21');
  assert.equal(entities.checkOut, '2026-12-23');
});
