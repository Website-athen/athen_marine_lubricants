// Receives the website forms (quote, contact, careers, partner) and emails them via Resend.
// Env vars (Vercel > Project > Settings > Environment Variables):
//   RESEND_API_KEY  required
//   FORM_TO         optional, default support@athenmarine.com
//   FORM_FROM       optional, default "Athen Marine Website <website@athenmarine.com>" (athenmarine.com is verified in Resend)
//   TURNSTILE_SITE_KEY    Cloudflare Turnstile site key (public). Served to the pages by GET /api/form?config=1.
//   TURNSTILE_SECRET_KEY  Cloudflare Turnstile secret key. When set, every POST must carry a valid Turnstile token.
//                         When unset, the CAPTCHA check is skipped (the honeypot below still applies).
const TITLES = {
  'request-quote': 'New Quote Request',
  contact: 'New Contact Enquiry',
  careers: 'New Careers Application',
  'partner-with-us': 'New Partnership Enquiry'
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Hidden "website" field: people never see it, bots that fill every input do.
const HONEYPOT = 'website';
// Fields that are spam checks, not part of the enquiry, so they are left out of the email.
const SKIP = new Set([HONEYPOT, 'cf-turnstile-response']);

async function turnstileOk(token, ip) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const params = new URLSearchParams({ secret: process.env.TURNSTILE_SECRET_KEY, response: token });
  if (ip) params.set('remoteip', ip);
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: params });
    const data = await r.json();
    return data.success === true;
  } catch (e) {
    return false;
  }
}

module.exports = async (req, res) => {
  if (req.method === 'GET' && req.query && req.query.config) {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.status(200).json({ turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || '' });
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
  if (process.env.TURNSTILE_SECRET_KEY) {
    const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (!(await turnstileOk(body['cf-turnstile-response'], ip))) {
      return res.status(400).send('Sorry, we could not verify that you are human. Please go back, wait a moment for the security check to finish, and send the form again.');
    }
  }
  // Number fields can be bypassed by bots posting directly; keep them numeric.
  if (body.vessel_count && !/^\d{1,5}$/.test(String(body.vessel_count).trim())) {
    return res.status(400).send('Please enter the number of vessels as a number.');
  }

  const fields = Object.entries(body).filter(([k, v]) => !k.startsWith('_') && !SKIP.has(k) && !/nonce$/i.test(k) && v !== '');
  const email = String(body.email || '');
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
  if (!r.ok) return res.status(502).send(`Sorry, we could not send your message. Please email ${inbox}.`);
  res.writeHead(303, { Location: next });
  res.end();
};
