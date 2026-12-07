import 'dotenv/config';
import { fixtureTarget } from '../seed/tierAcceptance.js';

const uri = fixtureTarget();
process.env.MONGODB_URI = uri;
process.env.PORT = process.env.TIER_FIXTURE_PORT ?? '3001';
process.env.HOST = '127.0.0.1';
process.env.BASE_URL = `http://127.0.0.1:${process.env.PORT}`;
process.env.WALLET_MOCK = 'true';
await import('../src/server.js');
