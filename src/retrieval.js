import { collections } from './store.js';
import { tokenize } from './util.js';

/**
 * Lexical retrieval over the per-property knowledge base.
 * Works fully offline, so the bot degrades gracefully instead of going dark.
 */
export function scoreKnowledgeItem(item, queryTokens, intent) {
  const itemTokens = new Set([
    ...tokenize(item.question || ''),
    ...tokenize(item.answer || ''),
    ...(item.tags || []).flatMap((tag) => tokenize(tag)),
  ]);

  if (queryTokens.size === 0 || itemTokens.size === 0) return 0;

  let overlap = 0;
  for (const token of queryTokens) {
    if (itemTokens.has(token)) overlap += 1;
  }
  const coverage = overlap / Math.sqrt(queryTokens.size);

  let score = coverage;
  if (item.intent && item.intent === intent) score += 0.35;
  if (item.tags?.some((tag) => queryTokens.has(tag))) score += 0.12;
  if (item.pinned) score += 0.2;

  return Math.min(1, Number(score.toFixed(3)));
}

export function searchKnowledge(query, { propertyId = null, intent = null, limit = 5, items = null } = {}) {
  const source = items || collections.knowledge.all();
  const queryTokens = new Set(tokenize(query));

  const scored = source
    .filter((item) => !propertyId || item.propertyId === propertyId || item.propertyId === 'global')
    .map((item) => {
      let score = scoreKnowledgeItem(item, queryTokens, intent);
      // A property-specific answer beats a generic one on an otherwise equal match.
      if (item.propertyId && item.propertyId !== 'global') score = Math.min(1, score + 0.02);
      if (item.propertyId === 'global') score = Math.max(0, score - 0.02);
      return { item, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map((entry) => ({
    id: entry.item.id,
    question: entry.item.question,
    answer: entry.item.answer,
    tags: entry.item.tags || [],
    intent: entry.item.intent || null,
    propertyId: entry.item.propertyId || 'global',
    score: entry.score,
  }));
}

export function buildContext(results) {
  if (!results.length) return '';
  return results
    .map((result, index) => `[${index + 1}] Q: ${result.question}\nA: ${result.answer}`)
    .join('\n\n');
}
