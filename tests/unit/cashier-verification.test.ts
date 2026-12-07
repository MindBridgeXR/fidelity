import { it, expect } from 'vitest';
import { loadConfig } from '../../src/config.js';

it('does not expose or accept retired cashier bypass settings as configuration', () => {
  const config = loadConfig({
    MONGODB_URI: 'mongodb+srv://cluster.mongodb.net/fidelity_test',
    CASHIER_TEST_CUSTOMER_ID: '00000000-0000-4000-a000-000000000001',
    CASHIER_TEST_UNTIL: '2099-01-01T00:00:00.000Z',
  });
  expect(config).not.toHaveProperty('CASHIER_TEST_CUSTOMER_ID');
  expect(config).not.toHaveProperty('CASHIER_TEST_UNTIL');
});
