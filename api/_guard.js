// Extra anti-spam rules for api/form.js, all in our own code (no outside service).
// Files starting with "_" in /api are not exposed as endpoints by Vercel.
const crypto = require('crypto');

// ---- Only accept posts made from our own pages ----
const OWN_HOSTS = /^(?:www\.)?athenmarine\.com$|^athenmarinelubricants[a-z0-9-]*\.vercel\.app$|^localhost$|^127\.0\.0\.1$/i;
function hostOf(url) {
  try { return new URL(url).hostname; } catch (e) { return ''; }
}
function fromOwnSite(req) {
  const h = req.headers || {};
  const origin = h.origin && h.origin !== 'null' ? h.origin : h.referer;
  if (origin) return OWN_HOSTS.test(hostOf(origin));
  // Same-origin fetches (GET) may carry no Origin; modern browsers always send Sec-Fetch-Site.
  return h['sec-fetch-site'] === 'same-origin';
}

// ---- Rate limits (kept in memory, so per server instance: stops bursts, not slow drips) ----
const hits = new Map();
function limited(bucket, ip, max, windowMs) {
  const now = Date.now();
  const key = bucket + '|' + ip;
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (now - v[v.length - 1] > windowMs) hits.delete(k);
  return list.length > max;
}

// Same message sent again within 10 minutes: accept quietly but do not email twice.
const recent = new Map();
const dupKey = (body) => crypto.createHash('sha256').update(JSON.stringify([body.email, body.message, body._form])).digest('hex');
function duplicate(body) {
  const now = Date.now();
  for (const [k, t] of recent) if (now - t > 10 * 60 * 1000) recent.delete(k);
  return recent.has(dupKey(body));
}
const remember = (body) => recent.set(dupKey(body), Date.now());

// ---- Field sanity: what a real enquiry looks like ----
const NAME_FIELDS = ['company_name', 'contact_person', 'full_name', 'name', 'company'];
function fieldProblem(body) {
  for (const [k, v] of Object.entries(body)) {
    if (k.startsWith('_')) continue;
    const s = Array.isArray(v) ? v.join(' ') : String(v);
    if (s.length > (k === 'message' ? 5000 : 300)) return 'One of the fields is too long.';
  }
  for (const k of NAME_FIELDS) {
    const s = String(body[k] || '');
    if (s && (s.length > 120 || /[@<>{}]|\d{5,}/.test(s))) return 'Please enter a real name (no email addresses or numbers).';
  }
  if (body.phone && !/^[+\d\s()\-./]{5,30}$/.test(String(body.phone).trim())) return 'Please enter the phone number using digits only.';
  return '';
}

// ---- Spam score ----
// Strong words block on their own; others add up. Tuned for a B2B marine lubricants enquiry form.
const STRONG = /\b(viagra|cialis|casino|porn|xxx|escort|bitcoin|crypto|forex|backlinks?|seo services?|guest post|rank(ing)? (your|on) google|first page of google|essay|onlyfans|betting|payday loan|weight loss|posture corrector)\b/i;
const MEDIUM = /\b(seo|marketing services?|digital marketing|lead generation|web ?design|website redesign|increase your (sales|traffic|revenue)|click here|promo code|discount code|free trial|limited time|unsubscribe|opt[- ]out|telegram|investment opportunity|dear (sir|madam|business owner)|we noticed your website|your website|traffic|followers|reviews? for your business|% off|buy now|order now|shipping worldwide|free shipping|best price guaranteed)\b/gi;

function spamScore(body, signals) {
  const text = Object.entries(body).filter(([k]) => !k.startsWith('_')).map(([, v]) => (Array.isArray(v) ? v.join(' ') : String(v))).join('\n');
  const msg = String(body.message || '');
  let score = 0;
  if (STRONG.test(text)) score += 5;
  score += Math.min(6, 2 * (text.match(MEDIUM) || []).length);
  // Mostly non-Latin letters (common in bulk spam; real enquiries here are in English).
  const letters = text.replace(/[^\p{L}]/gu, '');
  const latin = text.replace(/[^\p{Script=Latin}]/gu, '');
  if (letters.length > 20 && latin.length / letters.length < 0.6) score += 3;
  // Shouting.
  const caps = msg.replace(/[^A-Z]/g, '').length;
  const lower = msg.replace(/[^a-z]/g, '').length;
  if (msg.length > 40 && caps > lower * 2) score += 2;
  // Lots of contact details pasted into the message.
  if ((msg.match(/[^@\s]+@[^@\s]+\.[a-z]{2,}/gi) || []).length + (msg.match(/\+?\d[\d\s-]{8,}\d/g) || []).length >= 3) score += 2;
  // Behaviour: no keyboard, mouse or touch at all means a script filled the form.
  if (signals.keys + signals.pointers === 0) score += 5;
  // A long message "typed" with almost no key presses (pasted bulk text), or typed impossibly fast.
  if (msg.length > 300 && signals.keys < 5) score += 2;
  if (signals.activeMs > 0 && signals.activeMs < 2500 && text.length > 120) score += 3;
  return score;
}
const SPAM_THRESHOLD = 5;

function readSignals(raw) {
  const [keys, pointers, activeMs] = String(raw || '').split('.').map((n) => Math.max(0, parseInt(n, 10) || 0));
  return { keys: keys || 0, pointers: pointers || 0, activeMs: activeMs || 0 };
}

module.exports = { fromOwnSite, limited, duplicate, remember, fieldProblem, spamScore, SPAM_THRESHOLD, readSignals };
