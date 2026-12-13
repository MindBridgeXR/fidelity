import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { publicServiceRoutes } from '../../src/routes/service.js';
import { serviceDisclosure } from '../../src/views/service.js';
import { loginPage } from '../../src/views/staff.js';

it('provides public service and data-use explanations without collecting credentials or redirecting bots', async () => {
  const app = Fastify();
  publicServiceRoutes(app);
  try {
    for (const url of ['/', '/about', '/privacy']) {
      const user = await app.inject({ url, headers: { 'user-agent': 'Mobile Safari' } });
      const bot = await app.inject({ url, headers: { 'user-agent': 'Googlebot' } });
      expect(user.statusCode).toBe(200);
      expect(user.headers.location).toBeUndefined();
      expect(user.body).toBe(bot.body);
      expect(user.body).not.toMatch(/<form\b|<input\b|<iframe\b|<script\b/i);
      expect(user.body).toContain('/staff/login?lang=en');
      expect(user.body).toContain('merchant');
      const arabic = await app.inject(`${url}?lang=ar`);
      expect(arabic.statusCode).toBe(200);
      expect(arabic.body).toContain('dir="rtl"');
      expect(arabic.body).toContain('التاجر');
    }
    const privacy = (await app.inject('/privacy')).body;
    expect(privacy).toContain('Twilio Verify');
    expect(privacy).toContain('Apple Wallet');
    expect(privacy).toContain('Membership records are retained separately');
    expect(privacy).not.toContain('support@');
  } finally {
    await app.close();
  }
});

it('identifies the merchant/platform relationship safely and leaves login on the same origin', () => {
  const notice = serviceDisclosure('en', '<script>Merchant</script>');
  expect(notice).toContain('&lt;script&gt;Merchant&lt;/script&gt; uses Fidelity');
  expect(notice).toContain('The merchant provides your membership benefits');
  expect(notice).not.toContain('<script>Merchant');
  for (const lang of ['en', 'ar'] as const) {
    const login = loginPage(lang, 'test-csrf-token');
    expect(login).toContain(`/about?lang=${lang}`);
    expect(login).toContain(`/privacy?lang=${lang}`);
    expect(login).toContain(`action="/staff/login?lang=${lang}"`);
    expect(login).toContain('value="test-csrf-token"');
  }
});
