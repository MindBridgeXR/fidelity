import { describe, expect, it } from 'vitest';
import { resolveMongoUri } from '../../src/db/target.js';

describe('MongoDB configuration', () => {
  it('requires an authenticated MongoDB URI with an application database', () => {
    expect(() => resolveMongoUri({})).toThrow('MONGODB_URI');
    expect(() => resolveMongoUri({ MONGODB_URI: 'postgresql://localhost/app' })).toThrow();
    expect(() => resolveMongoUri({ MONGODB_URI: 'mongodb://localhost:27017/admin' })).toThrow(
      'application database',
    );
  });

  it('accepts local replica-set and externally managed SRV URIs without rewriting credentials', () => {
    const local =
      'mongodb://fidelity_app:secret@localhost:27017/fidelity?replicaSet=rs0&authSource=fidelity';
    const external = 'mongodb+srv://app:encoded%40password@cluster.example/fidelity';
    expect(resolveMongoUri({ MONGODB_URI: local })).toBe(local);
    expect(resolveMongoUri({ MONGODB_URI: external })).toBe(external);
  });

  it('does not disclose invalid credential values in configuration errors', () => {
    const secret = 'sensitive-password';
    expect(() => resolveMongoUri({ MONGODB_URI: `not-a-uri-${secret}` })).toThrow();
    try {
      resolveMongoUri({ MONGODB_URI: `not-a-uri-${secret}` });
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
  });
});
