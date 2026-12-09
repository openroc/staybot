export function nowIso() {
  return new Date().toISOString();
}

export function todayIso(tzOffsetHours = 0) {
  const d = new Date();
  d.setHours(d.getHours() + tzOffsetHours);
  return d.toISOString().slice(0, 10);
}

export function addDays(dateOrIso, days) {
  const d = typeof dateOrIso === 'string' ? new Date(dateOrIso) : new Date(dateOrIso);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromIso, toIso) {
  const a = new Date(`${fromIso}T00:00:00Z`).getTime();
  const b = new Date(`${toIso}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86400000);
}

export function dateRangeOverlaps(aStart, aEnd, bStart, bEnd) {
  return new Date(aStart) < new Date(bEnd) && new Date(bStart) < new Date(aEnd);
}

export function addMinutes(iso, minutes) {
  const d = new Date(iso);
  d.setMinutes(d.getMinutes() + minutes);
  return d.toISOString();
}

export function money(amount, currency = 'USD') {
  const value = Number(amount) || 0;
  return `${currency} ${value.toFixed(2)}`;
}

export function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'to', 'of', 'in', 'on', 'at', 'for', 'and', 'or',
  'do', 'does', 'did', 'i', 'we', 'you', 'my', 'our', 'your', 'it', 'that', 'this', 'with', 'can', 'could',
  'would', 'please', 'hi', 'hello', 'hey', 'thanks', 'thank', 'there', 'what', 'whats', 'how', 'me', 'have',
  'has', 'am', 'get', 'got', 'any', 'about', 'if', 'when', 'where', 'so', 'just', 'also', "we're",
]);

export function tokenize(text) {
  const normalized = normalize(text);
  const tokens = [];
  for (const raw of normalized.split(' ')) {
    if (!raw) continue;
    // Chinese: treat each character as a token so Chinese FAQs stay searchable.
    if (/[\u4e00-\u9fff]/.test(raw)) {
      for (const ch of raw) tokens.push(ch);
      continue;
    }
    if (raw.length <= 2 || STOPWORDS.has(raw)) continue;
    tokens.push(raw);
    // keep a stemmed-ish variant so "parking"/"park" match
    if (raw.endsWith('ing') && raw.length > 5) tokens.push(raw.slice(0, -3));
    else if (raw.endsWith('s') && raw.length > 3) tokens.push(raw.slice(0, -1));
  }
  return tokens;
}

export function uid(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

export function truncate(text, max = 400) {
  const str = String(text || '');
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}
