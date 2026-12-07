import type { PrismaClient } from '@prisma/client';
import { lockAppleDevice, nextPassUpdateTag } from './passUpdates.js';
import { requestWalletDelivery } from './walletDelivery.js';
import { acquireTransactionLock } from './mongo.js';

export function registerApplePass(
  db: PrismaClient,
  passId: string,
  deviceLibraryId: string,
  pushToken: string,
) {
  return db.$transaction(
    async (tx) => {
      await lockAppleDevice(tx, deviceLibraryId);
      // Use the same pass-before-clock ordering as drink confirmation.
      await acquireTransactionLock(tx, `pass:${passId}`);
      const old = await tx.appleDevice.findUnique({ where: { deviceLibraryId } });
      const updatedAt = new Date(Math.max(Date.now(), (old?.updatedAt.getTime() ?? 0) + 1));
      const device = await tx.appleDevice.upsert({
        where: { deviceLibraryId },
        create: { deviceLibraryId, pushToken, updatedAt },
        update: { pushToken, updatedAt },
      });
      const existing = await tx.appleRegistration.findUnique({
        where: { passId_deviceId: { passId, deviceId: device.id } },
      });
      if (existing) {
        if (old?.pushToken !== pushToken) await requestWalletDelivery(tx, passId, ['APPLE']);
        return { inserted: false, tokenChanged: old?.pushToken !== pushToken };
      }
      const updateTag = await nextPassUpdateTag(tx);
      await tx.appleRegistration.create({ data: { passId, deviceId: device.id, updateTag } });
      await requestWalletDelivery(tx, passId, ['APPLE']);
      return { inserted: true, tokenChanged: true };
    },
    { maxWait: 10000, timeout: 15000 },
  );
}

export function unregisterApplePass(db: PrismaClient, passId: string, deviceLibraryId: string) {
  return db.$transaction(async (tx) => {
    await lockAppleDevice(tx, deviceLibraryId);
    const device = await tx.appleDevice.findUnique({ where: { deviceLibraryId } });
    if (!device) return;
    await tx.appleRegistration.deleteMany({ where: { passId, deviceId: device.id } });
    if (!(await tx.appleRegistration.count({ where: { deviceId: device.id } })))
      await tx.appleDevice.delete({ where: { id: device.id } });
  });
}

export function changedAppleSerials(db: PrismaClient, deviceLibraryId: string, since?: bigint) {
  return db.appleDevice
    .findUnique({
      where: { deviceLibraryId },
      include: { registrations: { include: { pass: true } } },
    })
    .then((device) =>
      (device?.registrations ?? [])
        .map(({ pass, updateTag }) => ({
          serial: pass.appleSerial,
          tag: pass.updateTag > updateTag ? pass.updateTag : updateTag,
        }))
        .filter(({ tag }) => tag > (since ?? -1n))
        .sort((left, right) =>
          left.tag === right.tag
            ? left.serial.localeCompare(right.serial)
            : left.tag < right.tag
              ? -1
              : 1,
        ),
    );
}
