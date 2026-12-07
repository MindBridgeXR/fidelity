import { createMongoDb } from './mongo.js';

export function createDb(mongoUri: string) {
  return createMongoDb(mongoUri);
}
