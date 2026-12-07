import { describe, expect, it } from 'vitest';
import { migrateRow } from '../../scripts/migrate-postgres-to-mongo.js';

describe('PostgreSQL-to-MongoDB row conversion', () => {
  it('preserves string IDs and exact signed 64-bit values', () => {
    const row = migrateRow('Pass', {
      id: 'existing-uuid',
      rewardBalanceMilli: '9223372036854775807',
      updateTag: '-9223372036854775808',
    });

    expect(row._id).toBe('existing-uuid');
    expect(row.rewardBalanceMilli).toBe(9223372036854775807n);
    expect(row.updateTag).toBe(-9223372036854775808n);
  });

  it('preserves binary assets and maps compound registration IDs', () => {
    const bytes = Buffer.from([0, 1, 254, 255]);
    const asset = migrateRow('StoredAsset', { key: 'logo', data: bytes });
    const registration = migrateRow('AppleRegistration', {
      passId: 'pass-id',
      deviceId: 'device-id',
    });

    expect(asset._id).toBe('logo');
    expect(asset.data).toBe(bytes);
    expect(registration._id).toBe('pass-id:device-id');
  });

  it('rejects invalid and out-of-range integer values', () => {
    expect(() => migrateRow('Pass', { id: 'p', rewardBalanceMilli: '1.2' })).toThrow(
      'Pass.rewardBalanceMilli contains an invalid integer value.',
    );
    expect(() =>
      migrateRow('Pass', { id: 'p', rewardBalanceMilli: '9223372036854775808' }),
    ).toThrow('Pass.rewardBalanceMilli exceeds the signed 64-bit MongoDB integer range.');
  });
});
