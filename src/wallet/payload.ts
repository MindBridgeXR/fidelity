import type { walletobjects_v1 } from 'googleapis/build/src/apis/walletobjects/v1.js';
import type { RenderedCard } from '../render/card.js';
import { messages } from '../i18n/index.js';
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
  const classId = `${issuerId}.fidelity_${card.restaurant.id}_${card.rank.minPoints}`;
  const objectId = `${issuerId}.${card.googleObjectId}`;
  const image = (uri: string, en: string, ar: string): walletobjects_v1.Schema$Image => ({
    sourceUri: { uri },
    contentDescription: localized(en, ar),
  });
  const loyaltyClass: LoyaltyClass = {
    id: classId,
    issuerName: card.restaurant.name,
    programName: programTitle(card.restaurant),
    reviewStatus: 'UNDER_REVIEW',
    countryCode: card.restaurant.defaultCountry,
    programLogo: image(
      new URL(card.restaurant.logoUrl ?? '/assets/wallet-logo.png', baseUrl).href,
      card.restaurant.name,
      card.restaurant.name,
    ),
    hexBackgroundColor: appearance.background,
    accountNameLabel: messages.en.member,
    localizedAccountNameLabel: localized(messages.en.member, messages.ar.member),
    rewardsTier: card.rank.name,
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
    state: 'ACTIVE',
    accountName: card.customerName,
    barcode: { type: 'QR_CODE', value: card.token },
    heroImage: image(
      new URL(`/assets/strip/${card.stripHash}.png`, baseUrl).href,
      appearance.progressText,
      membershipPresentation(card.restaurant, card.tiers, card.points, 'ar').progressText,
    ),
    loyaltyPoints: {
      label: messages.en.points,
      localizedLabel: localized(messages.en.points, messages.ar.points),
      balance: card.loyalty
        ? { int: null, double: card.points, string: null }
        : {
            int: card.points,
            ...(card.restaurant.currentLoyaltyProgramId ? { double: null, string: null } : {}),
          },
    },
    textModulesData: [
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
        id: 'stamps',
        header: messages.en.stamps,
        body: next('en'),
        localizedBody: localized(next('en'), next('ar')),
        localizedHeader: localized(messages.en.stamps, messages.ar.stamps),
      },
    ],
  };
  return { loyaltyClass, loyaltyObject, classId, objectId };
}
