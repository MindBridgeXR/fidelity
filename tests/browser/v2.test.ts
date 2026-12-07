import { it } from 'vitest';

it('completes V2 onboarding and a recoverable mobile purchase in Chromium', async () => {
  await import('../../scripts/smoke-v2.js');
}, 120000);
