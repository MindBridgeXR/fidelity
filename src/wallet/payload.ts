import type { walletobjects_v1 } from 'googleapis/build/src/apis/walletobjects/v1.js';
import type { RenderedCard } from '../render/card.js';
import { messages } from '../i18n/index.js';
import { createHash } from 'node:crypto';
import { programTitle } from '../cards/presentation.js';
import { tierState } from '../commerce/tiers.js';
import { membershipPresentation } from '../cards/membership.js';

export type LoyaltyClass = walletobjects_v1.Schema$LoyaltyClass;
export type LoyaltyObject = walletobjects_v1.Schema$LoyaltyObject;

function localized(en: string, ar: string): walletobjects_v1.Schema$LocalizedString {
  return {
    defaultValue: { language: 'en', value: en },
    translatedValues: [{ language: 'ar', value: ar }],
  };
}

export function googlePayload(card: RenderedCard, issuerId: string, baseUrl: string) {
  card = {
    ...card,
    ...tierState(card.points, card.tiers),
    loyalty: undefined,
  };
  const appearance = membershipPresentation(card.restaurant, card.tiers, card.points, 'en');
  const next = (lang: 'en' | 'ar') => {
    const model = membershipPresentation(card.restaurant, card.tiers, card.points, lang);
    return model.progressText;
  };
  const association = `${card.restaurant.id}:${card.restaurant.activeTierProgramId ?? 'legacy'}`;
  const classId = `${issuerId}.fidelity_${createHash('sha256').update(association).digest('hex')}`;
  const assetRoot = new URL(`/assets/google/merchants/${card.restaurant.id}/`, baseUrl);
  const asset = (name: string) =>
    new URL(`${name}.png?v=${card.restaurant.cardRevision}`, assetRoot).href;
  const objectId = `${issuerId}.${card.googleObjectId}`;
  const image = (uri: string, en: string, ar: string): walletobjects_v1.Schema$Image => ({
    sourceUri: { uri },
    contentDescription: localized(en, ar),
  });
  const loyaltyClass: LoyaltyClass = {
    id: classId,
    issuerName: 'Fidelity by MindbridgeXR',
    programName: `${card.restaurant.name} · ${programTitle(card.restaurant)}`.slice(0, 120),
    reviewStatus: 'UNDER_REVIEW',
    countryCode: card.restaurant.defaultCountry,
    programLogo: image(asset('logo'), card.restaurant.name, card.restaurant.name),
    hexBackgroundColor: appearance.background,
    accountNameLabel: messages.en.member,
    localizedAccountNameLabel: localized(messages.en.member, messages.ar.member),
    rewardsTierLabel: messages.en.rank,
    localizedRewardsTierLabel: localized(messages.en.rank, messages.ar.rank),
    multipleDevicesAndHoldersAllowedStatus: 'ONE_USER_ALL_DEVICES',
    classTemplateInfo: {
      cardTemplateOverride: {
        cardRowTemplateInfos: [
          {
            twoItems: {
              startItem: {
                firstValue: { fields: [{ fieldPath: "object.textModulesData['rank']" }] },
              },
              endItem: {
                firstValue: { fields: [{ fieldPath: "object.textModulesData['discount']" }] },
              },
            },
          },
        ],
      },
    },
  };
  const loyaltyObject: LoyaltyObject = {
    id: objectId,
    classId,
    state:
      card.membershipVerified !== false &&
      card.restaurant.status === 'ACTIVE' &&
      (!card.service || card.service.available)
        ? 'ACTIVE'
        : 'INACTIVE',
    accountName: card.customerName,
    barcode: { type: 'QR_CODE', value: card.token },
    heroImage: image(asset('hero'), card.restaurant.name, card.restaurant.name),
    loyaltyPoints: {
      label: 'Purchases',
      localizedLabel: localized('Purchases', 'المشتريات'),
      balance: { int: card.points, double: null, string: null },
    },
    textModulesData: [
      {
        id: 'platform',
        header: 'Loyalty service',
        body: `Fidelity operates this loyalty service for ${card.restaurant.name}. Benefits are provided by the merchant.`,
        localizedHeader: localized('Loyalty service', 'خدمة الولاء'),
        localizedBody: localized(
          `Fidelity operates this loyalty service for ${card.restaurant.name}. Benefits are provided by the merchant.`,
          `تدير Fidelity خدمة الولاء لدى ${card.restaurant.name}. يوفر التاجر مزايا العضوية.`,
        ),
      },
      {
        id: 'purchases',
        header: 'Qualifying purchases',
        body: String(card.points),
        localizedHeader: localized('Qualifying purchases', 'المشتريات المؤهلة'),
        localizedBody: localized(
          String(card.points),
          new Intl.NumberFormat('ar').format(card.points),
        ),
      },
      ...(card.service && !card.service.available
        ? [
            {
              id: 'service',
              header: 'Service unavailable',
              body: `${messages.en.serviceUnavailable} ${messages.en.walletServiceNotice}`,
              localizedHeader: localized('Service unavailable', 'الخدمة غير متاحة'),
              localizedBody: localized(
                `${messages.en.serviceUnavailable} ${messages.en.walletServiceNotice}`,
                `${messages.ar.serviceUnavailable} ${messages.ar.walletServiceNotice}`,
              ),
            },
          ]
        : []),
      ...(card.restaurant.cardTagline
        ? [
            {
              id: 'program',
              header: messages.en.programMessage,
              body: card.restaurant.cardTagline,
              localizedHeader: localized(messages.en.programMessage, messages.ar.programMessage),
            },
          ]
        : []),
      {
        id: 'rank',
        header: messages.en.rank,
        body: card.rank.name,
        localizedHeader: localized(messages.en.rank, messages.ar.rank),
      },
      {
        id: 'discount',
        header: messages.en.discount,
        body: `${card.rank.discountPct}%`,
        localizedHeader: localized(messages.en.discount, messages.ar.discount),
        localizedBody: localized(
          `${card.rank.discountPct}%`,
          `${new Intl.NumberFormat('ar').format(card.rank.discountPct)}٪`,
        ),
      },
      {
        id: 'progress',
        header: 'Tier progress',
        body: next('en'),
        localizedBody: localized(next('en'), next('ar')),
        localizedHeader: localized('Tier progress', 'التقدم في المستوى'),
      },
    ],
  };
  return { loyaltyClass, loyaltyObject, classId, objectId };
}
