import { normalize, tokenize } from './util.js';

/**
 * Rule-based intent detection. Deterministic and offline, so the bot keeps
 * working even when the LLM is unreachable (host wifi out, model down, ...).
 */
const INTENTS = [
  {
    id: 'emergency',
    weight: 3,
    keywords: ['emergency', 'urgent', 'gas leak', 'smoke', 'fire', 'flood', 'flooding', 'carbon monoxide',
      'no heat', 'broken lock', 'locked out', '锁住', '漏水', '着火', '燃气', '危险', '紧急'],
  },
  {
    id: 'complaint',
    weight: 3,
    keywords: ['complaint', 'unacceptable', 'dirty', 'dirty room', 'not clean', 'rude', 'terrible', 'awful',
      'angry', 'disappointed', 'noise complaint', '投诉', '差评', '脏', '态度差'],
  },
  {
    id: 'refund',
    weight: 3,
    keywords: ['refund', 'money back', 'chargeback', 'reimburse', 'compensation', 'cancel my booking',
      'refund my', '退款', '退钱'],
  },
  {
    id: 'payment_request',
    weight: 3,
    keywords: ['pay', 'payment', 'invoice', 'receipt', 'balance due', 'deposit', 'how much do i owe',
      'charge my card', 'payment link', '付款', '发票', '欠款', '多少钱'],
  },
  {
    id: 'booking_change',
    weight: 3,
    keywords: ['change my booking', 'change my dates', 'extend', 'early check in', 'late check out',
      'add a night', 'add one night', 'move my reservation', '取消预订', '改期', '加一晚'],
  },
  {
    id: 'booking_status',
    weight: 2,
    keywords: ['my booking', 'reservation', 'confirmation code', 'booking details', 'is my booking confirmed',
      '预订', '订单号', '确认码'],
  },
  {
    id: 'availability',
    weight: 2,
    keywords: ['available', 'availability', 'is it free', 'any dates', 'open', 'book', 'reserve',
      'vacancy', '有空', '有空房', '预订', '订房'],
  },
  {
    id: 'cancellation',
    weight: 2,
    keywords: ['cancel', 'cancellation', 'cancelation', 'free cancellation', 'cancellation policy',
      '取消', '取消政策'],
  },
  {
    id: 'checkin',
    weight: 2,
    keywords: ['check in', 'checkin', 'check-in', 'arrival', 'arrive', 'key', 'keycode', 'access code', 'door code',
      '入住', '门锁', '密码', '几点到'],
  },
  {
    id: 'checkout',
    weight: 2,
    keywords: ['check out', 'checkout', 'check-out', 'leave', 'departure', 'luggage', 'late checkout',
      '退房', '几点走', '行李'],
  },
  {
    id: 'wifi',
    weight: 3,
    keywords: ['wifi', 'wi-fi', 'internet', 'password', 'network name', 'ssid', '密码', '无线网'],
  },
  {
    id: 'parking',
    weight: 2,
    keywords: ['parking', 'park', 'car', 'garage', 'drive', 'driveway', '车位', '停车'],
  },
  {
    id: 'pet_policy',
    weight: 2,
    keywords: ['pet', 'pets', 'dog', 'cat', 'animal', 'bring my dog', '宠物', '狗', '猫'],
  },
  {
    id: 'cleaning_fee',
    weight: 2,
    keywords: ['cleaning fee', 'cleaning fee', 'cleaning charge', 'housekeeping', 'cleaning cost',
      '清洁费', '保洁'],
  },
  {
    id: 'maintenance',
    weight: 2,
    keywords: ['broken', 'not working', 'leaking', 'no hot water', 'hot water', 'ac', 'air conditioning',
      'heater', 'fridge', 'oven', 'tv', 'washing machine', 'repair', 'maintenance', '坏了', '不制冷', '维修'],
  },
  {
    id: 'amenities',
    weight: 1,
    keywords: ['coffee', 'tea', 'kitchen', 'laundry', 'washer', 'dryer', 'towels', 'linens', 'tv',
      'roku', 'chromecast', 'pool', 'gym', 'hot tub', 'air conditioning', 'coffee machine',
      '咖啡', '洗衣机', '毛巾', '空调'],
  },
  {
    id: 'rules',
    weight: 2,
    keywords: ['rules', 'house rules', 'quiet hours', 'quiet time', 'no smoking', 'smoking', 'parties',
      'parties allowed', 'noise', 'quiet', '规定', '规矩', '禁烟'],
  },
  {
    id: 'transit',
    weight: 2,
    keywords: ['airport', 'transport', 'taxi', 'uber', 'train station', 'subway', 'bus', 'directions',
      'how to get', '机场', '交通', '打车', '地铁'],
  },
  {
    id: 'greeting',
    weight: 1,
    keywords: ['hello', 'hi ', 'hey', 'good morning', 'good evening', 'how are you', '你好', '在吗'],
  },
  {
    id: 'thankyou',
    weight: 1,
    keywords: ['thank', 'thanks', 'appreciate', 'cheers', '谢谢', '感谢'],
  },
  {
    id: 'accounting_followup',
    weight: 3,
    keywords: ['who owes', 'outstanding', 'overdue', 'unpaid', 'reminder', 'invoice status', 'balance',
      'collection', 'chase', '追款', '欠款名单', '催收'],
  },
  {
    id: 'scheduling',
    weight: 3,
    keywords: ['schedule', 'schedule cleaning', 'cleaning crew', 'turnover', 'turnover cleaning', 'housekeeping schedule',
      'cleaning task', 'booking calendar', '安排保洁', '排班', '保洁计划'],
  },
];

const DATE_PATTERN = /(\d{4}-\d{2}-\d{2})|(\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}(?:,?\s*\d{4})?)/i;
const NUMBER_PATTERN = /\b(\d{1,3})\s*(?:guests?|people|persons?|nights?|days?)\b/i;
const CODE_PATTERN = /\b([A-Z0-9]{6})\b/;

export function detectIntent(text) {
  const normalized = ` ${normalize(text)} `;
  const scores = [];
  for (const intent of INTENTS) {
    let score = 0;
    const hits = [];
    for (const keyword of intent.keywords) {
      const needle = normalize(keyword);
      if (!needle) continue;
      if (normalized.includes(` ${needle}`) || normalized.includes(`${needle} `) || normalized.includes(` ${needle}`)) {
        score += intent.weight;
        hits.push(keyword);
      } else if (needle.length >= 5 && normalized.includes(needle)) {
        score += intent.weight * 0.6;
        hits.push(keyword);
      }
    }
    if (score > 0) scores.push({ intent: intent.id, score: Number(score.toFixed(2)), hits });
  }

  scores.sort((a, b) => b.score - a.score);
  const top = scores[0] || { intent: 'unknown', score: 0, hits: [] };
  const second = scores[1] || { score: 0 };

  const strength = Math.min(1, top.score / 4);
  const margin = top.score > 0 ? (top.score - second.score) / top.score : 0;
  const confidence = Number((0.55 * strength + 0.45 * margin).toFixed(3));

  const entities = extractEntities(text);
  return { intent: top.intent, confidence, hits: top.hits, entities, alternatives: scores.slice(1, 3) };
}

export function extractEntities(text) {
  const raw = String(text || '');
  const entities = {};

  const date = raw.match(DATE_PATTERN);
  if (date) entities.date = date[0];

  const nights = raw.match(NUMBER_PATTERN);
  if (nights) {
    entities.guests = Number(nights[1]);
    entities.quantity = Number(nights[1]);
  }

  const code = raw.match(CODE_PATTERN);
  if (code && !/^\d{4,}$/.test(code[1])) entities.confirmationCode = code[1];

  const property = raw.match(/\b(?:at|in|to)\s+([A-Z][\w' -]{2,30}?)(?:\s+(?:apartment|unit|villa|house|studio|condo))?\s*(?:apartment|unit|villa|house|studio|condo)?\b/);
  if (property) entities.propertyHint = property[1].trim();

  const lang = /[\u4e00-\u9fff]/.test(raw) ? 'zh' : 'en';
  entities.language = lang;

  return entities;
}

export function detectSentiment(text) {
  const normalized = normalize(text);
  const negative = ['terrible', 'awful', 'unacceptable', 'angry', 'dirty', 'rude', 'worst', 'disappointed', '投诉', '差评'];
  const positive = ['thanks', 'thank you', 'great', 'perfect', 'lovely', 'clean', 'good', '谢谢', '很好'];
  const neg = negative.filter((word) => normalized.includes(word)).length;
  const pos = positive.filter((word) => normalized.includes(word)).length;
  if (neg > pos) return 'negative';
  if (pos > neg) return 'positive';
  return 'neutral';
}

export function tokenSet(text) {
  return new Set(tokenize(text));
}
