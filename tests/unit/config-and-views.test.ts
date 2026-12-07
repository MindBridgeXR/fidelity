import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { resolveLanguage } from '../../src/i18n/index.js';
import { escapeHtml } from '../../src/views/html.js';
import { loginPage } from '../../src/views/staff.js';
import { contrastingText } from '../../src/views/card.js';
import { restaurantSeedSchema } from '../../seed/schema.js';
import { testMongoUri } from '../../scripts/test-database.js';
import { timeZoneSchema } from '../../src/timezone.js';

describe('configuration and display boundaries', () => {
  it('requires HTTPS in production and validates proxy/worker configuration', () => {
    expect(() =>
      loadConfig({
        MONGODB_URI: 'mongodb://localhost:27017/fidelity?replicaSet=rs0',
        NODE_ENV: 'production',
        SESSION_SECRET: 'a'.repeat(64),
      }),
    ).toThrow();
    expect(() =>
      loadConfig({
        MONGODB_URI: 'mongodb://localhost:27017/fidelity?replicaSet=rs0',
        TRUST_PROXY_HOPS: '2',
      }),
    ).toThrow();
    expect(() =>
      loadConfig({
        MONGODB_URI: 'mongodb://localhost:27017/fidelity?replicaSet=rs0',
        WALLET_MAX_ATTEMPTS: '0',
      }),
    ).toThrow();
  });
  it('accepts named IANA timezones and rejects ambiguous numeric offsets', () => {
    for (const value of ['UTC', 'Asia/Qatar', 'America/New_York'])
      expect(timeZoneSchema.parse(value)).toBe(value);
    for (const value of ['+01:00', 'invalid', 'Earth/Nowhere'])
      expect(timeZoneSchema.safeParse(value).success).toBe(false);
  });
  it('runs without wallet credentials and parses false explicitly', () => {
    const config = loadConfig({
      MONGODB_URI: 'mongodb://localhost:27017/fidelity?replicaSet=rs0',
      WALLET_MOCK: 'false',
      APPLE_TEAM_ID: '',
    });
    expect(config.WALLET_MOCK).toBe(false);
    expect(config.APPLE_TEAM_ID).toBeUndefined();
    expect(config.PORT).toBe(3000);
    expect(() => loadConfig({ MONGODB_URI: 'file://local.db' })).toThrow();
  });
  it('selects language using explicit query then quality-ranked header', () => {
    expect(resolveLanguage({ lang: 'ar' }, 'en-US')).toBe('ar');
    expect(resolveLanguage({ lang: 'en' }, 'ar')).toBe('en');
    expect(resolveLanguage({}, 'en;q=0.2, ar-QA;q=0.9')).toBe('ar');
    expect(resolveLanguage({}, 'ar;q=0, en')).toBe('en');
    expect(resolveLanguage({}, 'fr, ar;q=0.8')).toBe('ar');
    expect(resolveLanguage({}, 'ar;q=invalid')).toBe('en');
    expect(resolveLanguage({})).toBe('en');
  });
  it('escapes every HTML metacharacter and chooses contrasting card text', () => {
    expect(escapeHtml('<script>"&\'</script>')).toBe(
      '&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;',
    );
    expect(contrastingText('#C62828')).toBe('#FFFFFF');
    expect(contrastingText('#F9A825')).toBe('#18251E');
  });
  it('links both login-page brand marks to the language-specific home page', () => {
    const html = loginPage('en', 'csrf-token');
    expect(html).toContain('<a class="wordmark" href="/?lang=en"');
    expect(html).toContain('<a href="/?lang=en" class="workspace-brand">');
  });
  it('provides the required tier-zero default', () => {
    expect(restaurantSeedSchema.parse({ slug: 'cafe', name: 'Café' }).tiers).toEqual([
      { name: 'Bronze', minPoints: 0, discountPct: 15, color: '#C62828' },
    ]);
  });
  it('validates seed colors, ranks, staff identity and bcrypt byte limit', () => {
    const base = { slug: 'cafe', name: 'Café' };
    const staff = { email: 'SARA@example.com', name: 'Sara', password: 'change-me' };
    expect(restaurantSeedSchema.parse({ ...base, staff: [staff] }).staff[0]?.email).toBe(
      'sara@example.com',
    );
    for (const override of [
      { brandColor: 'red' },
      { stampCount: 25 },
      { cooldownSeconds: -1 },
      { logoUrl: 'javascript:alert(1)' },
      { tiers: [] },
      { defaultCountry: 'ZZ' },
      { staff: [staff, { ...staff, email: 'sara@example.com' }] },
      { staff: [{ ...staff, password: 'ع'.repeat(40) }] },
    ])
      expect(restaurantSeedSchema.safeParse({ ...base, ...override }).success).toBe(false);
  });
  it('requires an explicit dedicated test database', () => {
    expect(() => testMongoUri({ NODE_ENV: 'test' })).toThrow();
    expect(() =>
      testMongoUri({
        NODE_ENV: 'test',
        MONGODB_TEST_URI: 'mongodb://localhost:27017/fidelity',
      }),
    ).toThrow();
    expect(() =>
      testMongoUri({
        NODE_ENV: 'test',
        MONGODB_TEST_URI: 'https://localhost/fidelity_test?replicaSet=rs0',
      }),
    ).toThrow();
    expect(
      testMongoUri({
        NODE_ENV: 'test',
        MONGODB_TEST_URI: 'mongodb+srv://cluster.mongodb.net/fidelity_test',
      }).pathname,
    ).toBe('/fidelity_test');
  });
});
