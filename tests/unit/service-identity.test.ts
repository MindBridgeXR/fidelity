import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { publicServiceRoutes } from '../../src/routes/service.js';
import { serviceDisclosure } from '../../src/views/service.js';
import { loginPage } from '../../src/views/staff.js';
import { verificationPage } from '../../src/views/verification.js';

it('provides public service and data-use explanations without collecting credentials or redirecting bots', async () => {
  const app = Fastify();
  publicServiceRoutes(app);
  try {
    for (const url of ['/', '/about', '/privacy', '/contact']) {
      const user = await app.inject({ url, headers: { 'user-agent': 'Mobile Safari' } });
      const bot = await app.inject({ url, headers: { 'user-agent': 'Googlebot' } });
      expect(user.statusCode).toBe(200);
      expect(user.headers.location).toBeUndefined();
      expect(user.body).toBe(bot.body);
      expect(user.body).not.toMatch(/<form\b|<input\b|<iframe\b|<script\b/i);
      if (url !== '/contact') expect(user.body).toContain('/staff/login?lang=en');
      expect(user.body).toContain('merchant');
      expect(user.body).toContain('Merchant loyalty platform');
      expect(user.body).toContain('Fidelity by <a href="https://mindbridgexr.com/"');
      for (const path of ['/about', '/privacy', '/contact'])
        expect(user.body).toContain(`href="${path}?lang=en"`);
      const arabic = await app.inject(`${url}?lang=ar`);
      expect(arabic.statusCode).toBe(200);
      expect(arabic.body).toContain('dir="rtl"');
      expect(arabic.body).toContain('التاجر');
      expect(arabic.body).toContain('منصة ولاء التجار');
    }
    const privacy = (await app.inject('/privacy')).body;
    expect(privacy).toContain('Twilio Verify');
    expect(privacy).toContain('Apple Wallet');
    expect(privacy).toContain('Membership records are retained separately');
    expect(privacy).not.toContain('support@');
    const contact = (await app.inject('/contact')).body;
    expect(contact).toContain('contact form on the MindbridgeXR website');
  } finally {
    await app.close();
  }
});

it('identifies the merchant beside the OTP field without exposing unescaped branding or changing verification controls', () => {
  const state: Parameters<typeof verificationPage>[4] = {
    pending: {
      _id: 'pending',
      merchantId: 'merchant',
      phoneE164: '+21620000000',
      name: 'Test member',
      email: null,
      generation: 'generation',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 900000),
      status: 'PENDING',
    },
    maskedPhone: '+216 •••• 00',
    configured: true,
    allowed: true,
    sent: true,
    problem: undefined,
    canCheck: true,
    busy: false,
    retrySeconds: 60,
    sendsLeft: 2,
    canResume: false,
  };
  for (const lang of ['en', 'ar'] as const) {
    const html = verificationPage('<script>Café</script>', 'cafe', lang, 'csrf', state);
    expect(html).toContain('aria-describedby="code-purpose"');
    expect(html).toContain('<p id="code-purpose">');
    expect(html).toContain('&lt;script&gt;Café&lt;/script&gt;');
    expect(html).not.toContain('<script>Café</script>');
    expect(html).not.toContain(state.pending.phoneE164);
    expect(html).toContain('autocomplete="one-time-code"');
    expect(html).toContain(`action="/join/cafe/verify?lang=${lang}"`);
    expect(html).toContain(
      lang === 'en' ? 'not a code for another service' : 'وليس رمزاً لخدمة أخرى',
    );
    const blocked = verificationPage('Café', 'cafe', lang, 'csrf', {
      ...state,
      canCheck: false,
    });
    expect(blocked).toMatch(/<input id="code"[^>]* disabled/);
    expect(blocked).toMatch(/class="primary-button"[^>]* disabled/);
  }
});

it('identifies the merchant/platform relationship safely and leaves login on the same origin', () => {
  const notice = serviceDisclosure('en', '<script>Merchant</script>');
  expect(notice).toContain('&lt;script&gt;Merchant&lt;/script&gt; uses Fidelity');
  expect(notice).toContain('The merchant provides your membership benefits');
  expect(notice).not.toContain('<script>Merchant');
  for (const lang of ['en', 'ar'] as const) {
    const login = loginPage(lang, 'test-csrf-token');
    expect(login).toContain(
      lang === 'en' ? '<h2>Sign in to Fidelity</h2>' : '<h2>تسجيل الدخول إلى Fidelity</h2>',
    );
    expect(login).not.toContain('Welcome back');
    expect(login).toContain(`/about?lang=${lang}`);
    expect(login).toContain(`/privacy?lang=${lang}`);
    expect(login).toContain(`/contact?lang=${lang}`);
    expect(login).toContain(`action="/staff/login?lang=${lang}"`);
    expect(login).toContain('value="test-csrf-token"');
  }
});
