import { describe, expect, it } from 'vitest';
import { fixtureTarget } from '../../seed/tierAcceptance.js';

describe('explicit fixture target guard', () => {
  it('refuses production, missing targets, normal databases and the app database before connecting', () => {
    for (const env of [
      { NODE_ENV: 'production', TIER_FIXTURE_URI: 'mongodb://localhost/acceptance_test' },
      { NODE_ENV: 'test' },
      { NODE_ENV: 'test', TIER_FIXTURE_URI: 'mongodb://localhost/fidelity' },
      {
        NODE_ENV: 'development',
        TIER_FIXTURE_URI: 'mongodb://localhost/acceptance_test',
        MONGODB_URI: 'mongodb://localhost/acceptance_test',
      },
    ])
      expect(() => fixtureTarget(env)).toThrow();
  });
  it('accepts a separate explicitly selected test database', () => {
    expect(
      fixtureTarget({
        NODE_ENV: 'test',
        TIER_FIXTURE_URI: 'mongodb://localhost/acceptance_test',
        MONGODB_URI: 'mongodb://localhost/fidelity',
      }),
    ).toContain('acceptance_test');
  });
});
