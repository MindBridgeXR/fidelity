import type { GoogleWalletClient } from '../../src/wallet/google.js';
import { GoogleRequestError } from '../../src/wallet/google.js';
import type { LoyaltyClass, LoyaltyObject } from '../../src/wallet/payload.js';

export class FakeGoogleClient implements GoogleWalletClient {
  readonly issuerId = '123456789';
  readonly classes = new Map<string, LoyaltyClass>();
  readonly objects = new Map<string, LoyaltyObject>();
  readonly calls: { method: string; id: string; value?: LoyaltyClass | LoyaltyObject }[] = [];
  beforePatch?: (id: string, value: LoyaltyObject) => Promise<void>;
  objectInsertRace = false;
  classInsertRace = false;
  failure?: Error;

  private record(method: string, id: string, value?: LoyaltyClass | LoyaltyObject) {
    this.calls.push({ method, id, value: value ? structuredClone(value) : undefined });
    if (this.failure) throw this.failure;
  }
  async getClass(id: string) {
    this.record('getClass', id);
    if (!this.classes.has(id)) throw new GoogleRequestError(404);
  }
  async insertClass(value: LoyaltyClass) {
    this.record('insertClass', value.id!, value);
    if (this.classInsertRace) {
      this.classes.set(value.id!, structuredClone(value));
      throw new GoogleRequestError(409);
    }
    if (this.classes.has(value.id!)) throw new GoogleRequestError(409);
    this.classes.set(value.id!, structuredClone(value));
  }
  async patchClass(id: string, value: LoyaltyClass) {
    this.record('patchClass', id, value);
    if (!this.classes.has(id)) throw new GoogleRequestError(404);
    this.classes.set(id, { ...this.classes.get(id), ...structuredClone(value) });
  }
  async insertObject(value: LoyaltyObject) {
    this.record('insertObject', value.id!, value);
    if (this.objectInsertRace) {
      this.objects.set(value.id!, structuredClone(value));
      throw new GoogleRequestError(409);
    }
    if (this.objects.has(value.id!)) throw new GoogleRequestError(409);
    this.objects.set(value.id!, structuredClone(value));
  }
  async patchObject(id: string, value: LoyaltyObject) {
    this.record('patchObject', id, value);
    await this.beforePatch?.(id, value);
    if (!this.objects.has(id)) throw new GoogleRequestError(404);
    this.objects.set(id, { ...this.objects.get(id), ...structuredClone(value) });
  }
  saveUrl(id: string) {
    this.record('saveUrl', id);
    return `https://pay.google.com/gp/v/save/test-${id}`;
  }
}
