// Receives the website forms (quote, contact, careers, partner) and emails them via Resend.
// Env vars (Vercel > Project > Settings > Environment Variables):
//   RESEND_API_KEY  required
//   FORM_TO         optional, default support@athenmarine.com
//   FORM_FROM       optional, default "Athen Marine Website <website@athenmarine.com>" (athenmarine.com is verified in Resend)
//   FORM_SECRET     optional, signs the anti-spam challenges (falls back to a value derived from RESEND_API_KEY)
//
// Anti-spam (all built into the site, no outside service):
//   1. GET /api/form?challenge=1 hands the page a signed proof-of-work puzzle. The browser solves it in the
//      background (about a second of work) and posts the answer as _pow. Bots that post without running the page,
//      or replay an old answer after an hour, are rejected.
//   2. The puzzle carries its issue time, so forms sent less than 3 seconds after the page loaded are rejected.
//   3. A picture code the visitor types in (drawn as strokes by api/_captcha.js, so it is not text in the page).
//      The challenge carries an HMAC of the right answer; GET /api/form?code=..&c=.. lets the page check a typed code
//      before sending, so a typo never loses the form.
//   4. A hidden "website" field (honeypot): people never see it, bots that fill every input do.
//   5. Content rules: the email domain must exist (DNS), must not be our own domain, and no field may contain links.
//   6. Advanced layer (api/_guard.js): posts only from our own pages, puzzles tied to the visitor's browser,
//      per-IP rate limits, duplicate suppression, field sanity checks, and a spam score from content and
//      human-behaviour signals (key presses, mouse/touch, time spent) collected by the page.
const crypto = require('crypto');
const dns = require('dns').promises;
const captcha = require('./_captcha');
const guard = require('./_guard');
const SUPPORT = 'support@athenmarine.com or WhatsApp +971 50 210 6852';
const TITLES = {
  'request-quote': 'New Quote Request',
  contact: 'New Contact Enquiry',
  careers: 'New Careers Application',
  'partner-with-us': 'New Partnership Enquiry'
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const HONEYPOT = 'website';
const POW_BITS = 16;
const MIN_MS = 3000;
const MAX_MS = 60 * 60 * 1000;
const secret = () => process.env.FORM_SECRET || crypto.createHash('sha256').update('am-form:' + (process.env.RESEND_API_KEY || 'dev')).digest('hex');
const sign = (str) => crypto.createHmac('sha256', secret()).update(str).digest('hex');
const zeroBits = (buf) => { let n = 0; for (const byte of buf) { if (byte === 0) { n += 8; continue; } n += Math.clz32(byte) - 24; break; } return n; };

const bindOf = (req) => crypto.createHash('sha256').update(String((req.headers || {})['user-agent'] || '')).digest('hex').slice(0, 16);
const codeSig = (salt, ts, code, bind) => sign(`code.${salt}.${ts}.${bind}.${String(code).trim().toUpperCase()}`);
const safeEq = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const OWN_DOMAINS = /@(?:[a-z0-9-]+\.)*athenmarine\.com$/i;
const LINK = /(https?:\/\/|www\.|<a\s|\[url|\[link|href=)/i;

const EMAIL_MESSAGES = {
  invalid: 'Please enter a valid email address.',
  own: 'Please use your own company email address, not an athenmarine.com address.',
  missing: 'That email address does not seem to exist.'
};
const emailError = (email) => (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email) ? 'invalid' : OWN_DOMAINS.test(email) ? 'own' : '');

async function emailDomainExists(email) {
  const domain = email.split('@')[1];
  const timeout = new Promise((done) => setTimeout(() => done('timeout'), 3000));
  const lookup = dns.resolveMx(domain).then((mx) => (mx.length ? 'yes' : 'no'), (e) =>
    e.code === 'ENODATA' ? dns.resolve4(domain).then(() => 'yes', () => 'no') : (e.code === 'ENOTFOUND' ? 'no' : 'timeout'));
  // If DNS itself is slow or failing, let the enquiry through rather than lose a real customer.
  return (await Promise.race([lookup, timeout])) !== 'no';
}

function powOk(answer, bind) {
  const m = /^([a-f0-9]{32})\.(\d{13})\.(\d{1,2})\.([a-f0-9]{64})\.(\d{1,10})$/.exec(typeof answer === 'string' ? answer : '');
  if (!m) return 'missing';
  const [, salt, ts, bits, sig, nonce] = m;
  const expected = sign(`${salt}.${ts}.${bits}.${bind}`);
  if (Number(bits) < POW_BITS || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return 'bad';
  const age = Date.now() - Number(ts);
  if (age < MIN_MS) return 'fast';
  if (age > MAX_MS) return 'old';
  return zeroBits(crypto.createHash('sha256').update(`${salt}.${ts}.${nonce}`).digest()) >= Number(bits) ? '' : 'bad';
}

module.exports = async (req, res) => {
  const ip = String((req.headers || {})['x-real-ip'] || (req.headers || {})['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const bind = bindOf(req);
  if (!guard.fromOwnSite(req)) return res.status(403).send('Forbidden');
  if (req.method === 'GET' && req.query && req.query.challenge) {
    if (guard.limited('challenge', ip, 40, 10 * 60 * 1000)) return res.status(429).json({ error: 'busy' });
    const salt = crypto.randomBytes(16).toString('hex');
    const ts = String(Date.now());
    res.setHeader('Cache-Control', 'no-store');
    const code = captcha.randomCode();
    return res.status(200).json({
      salt, ts, bits: POW_BITS, sig: sign(`${salt}.${ts}.${POW_BITS}.${bind}`),
      csig: codeSig(salt, ts, code, bind), length: captcha.LENGTH,
      image: 'data:image/svg+xml;base64,' + Buffer.from(captcha.drawSvg(code)).toString('base64')
    });
  }
  if (req.method === 'GET' && req.query && req.query.code) {
    if (guard.limited('code', ip, 30, 10 * 60 * 1000)) return res.status(429).json({ error: 'busy' });
    const [salt, ts, csig] = String(req.query.c || '').split('.');
    res.setHeader('Cache-Control', 'no-store');
    const ok = !!(salt && ts) && safeEq(csig, codeSig(salt, ts, req.query.code, bind));
    const email = String(req.query.email || '').trim();
    const emailProblem = !email ? '' : emailError(email) || (ok && !(await emailDomainExists(email)) ? 'missing' : '');
    return res.status(200).json({ ok, email: emailProblem });
  }
  if (req.method !== 'POST') return res.status(405).send('Method not allowed');
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const form = String(body._form || 'contact');
  const next = typeof body._next === 'string' && /^\/[a-z0-9\-\/]*\?sent=1$/.test(body._next) ? body._next : '/contact/?sent=1';

  // Honeypot filled in: pretend it worked so the bot learns nothing, but send no email.
  if (body[HONEYPOT]) {
    res.writeHead(303, { Location: next });
    return res.end();
  }
  if (guard.limited('post', ip, 6, 10 * 60 * 1000)) {
    return res.status(429).send(`Too many messages from your connection. Please try again later, or contact ${SUPPORT}.`);
  }
  const pow = powOk(body._pow, bind);
  if (pow === 'fast') return res.status(400).send('That was sent a little too quickly. Please go back, wait a few seconds and send the form again.');
  if (pow === 'old') return res.status(400).send('This page was open for too long. Please go back, refresh the page and send the form again.');
  if (pow) return res.status(400).send('Sorry, we could not verify that you are human. Please go back, refresh the page and send the form again.');
  const [salt, ts] = String(body._pow).split('.');
  if (!safeEq(body._csig, codeSig(salt, ts, body._code || '', bind))) {
    return res.status(400).send('The security code did not match. Please go back, refresh the page and type the new code.');
  }

  const email = String(body.email || '').trim();
  if (email) {
    const problem = emailError(email) || (!(await emailDomainExists(email)) ? 'missing' : '');
    if (problem) return res.status(400).send(EMAIL_MESSAGES[problem] + ' Please go back and change it.');
  }
  for (const [k, v] of Object.entries(body)) {
    if (!k.startsWith('_') && LINK.test(Array.isArray(v) ? v.join(' ') : String(v))) {
      return res.status(400).send('For security, links are not allowed in the form. Please go back and remove any web addresses.');
    }
  }

  const bad = guard.fieldProblem(body);
  if (bad) return res.status(400).send(bad + ' Please go back and correct it.');
  if (guard.spamScore(body, guard.readSignals(body._hx)) >= guard.SPAM_THRESHOLD) {
    return res.status(400).send(`Our spam filter stopped this message. If it is a real enquiry, please contact ${SUPPORT}.`);
  }

  // Number fields can be bypassed by bots posting directly; keep them numeric.
  if (body.vessel_count && !/^\d{1,5}$/.test(String(body.vessel_count).trim())) {
    return res.status(400).send('Please enter the number of vessels as a number.');
  }

  const fields = Object.entries(body).filter(([k, v]) => !k.startsWith('_') && k !== HONEYPOT && !/nonce$/i.test(k) && v !== '');
  const isCareers = form === 'careers';
  // Careers applications go to HR (env CAREERS_TO overrides); every other form goes to FORM_TO.
  const inbox = isCareers ? (process.env.CAREERS_TO || 'hr@athenmarine.com') : (process.env.FORM_TO || 'support@athenmarine.com');

  // Careers CV: sent by the page as base64url text in _cv_data, with its file name in _cv_name.
  let attachments;
  if (isCareers && typeof body._cv_data === 'string' && body._cv_data) {
    const name = String(body._cv_name || 'cv').replace(/[^\w.\- ()]/g, '_').slice(-120);
    const content = body._cv_data.replace(/-/g, '+').replace(/_/g, '/');
    if (!/\.(pdf|docx?)$/i.test(name) || !/^[A-Za-z0-9+/]+=*$/.test(content) || content.length > 4.2 * 1024 * 1024) {
      return res.status(400).send(`Please attach your CV as a PDF, DOC or DOCX file up to 3 MB, or email it to ${inbox}.`);
    }
    attachments = [{ filename: name, content }];
    fields.push(['cv', name + ' (attached)']);
  }

  // Same message twice in 10 minutes (double click, bot loop): show success, send once.
  if (guard.duplicate(body)) {
    res.writeHead(303, { Location: next });
    return res.end();
  }

  if (!process.env.RESEND_API_KEY) {
    return res.status(503).send(`The form is not configured yet. Please email ${inbox}.`);
  }
  const text = fields.map(([k, v]) => `${k.replace(/_/g, ' ')}: ${Array.isArray(v) ? v.join(', ') : v}`).join('\n');
  const html = '<table cellpadding="6">' + fields.map(([k, v]) =>
    `<tr><td><b>${esc(k.replace(/_/g, ' '))}</b></td><td>${esc(Array.isArray(v) ? v.join(', ') : v)}</td></tr>`).join('') + '</table>';
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.FORM_FROM || 'Athen Marine Website <website@athenmarine.com>',
      to: [inbox],
      subject: `${TITLES[form] || 'New Website Enquiry'} - Athen Marine`,
      reply_to: /^[^@\s]+@[^@\s]+$/.test(email) ? email : undefined,
      text, html, attachments
    })
  });
  if (r.ok) guard.remember(body);
  if (!r.ok) return res.status(502).send(`Sorry, we could not send your message. Please email ${inbox}.`);
  res.writeHead(303, { Location: next });
  res.end();
};
