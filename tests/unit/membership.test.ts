import { describe, expect, it } from 'vitest';
import { membershipPresentation } from '../../src/cards/membership.js';
import { fixtureTiers } from '../../seed/tierAcceptance.js';

describe('shared membership presentation', () => {
  const brand = {
    brandColor: '#284638',
    cardBackgroundColor: '#F5F2EA',
    cardAccentColor: '#284638',
  };
  it.each([
    [0, 'Starter', 15, 0],
    [2, 'Silver', 20, 0],
    [3, 'Silver', 20, 50],
    [4, 'Gold', 25, 100],
    [50, 'Gold', 25, 100],
  ] as const)(
    'renders %i lifetime purchases without changing tier economics',
    (points, name, discount, percent) => {
      const card = membershipPresentation(brand, fixtureTiers, points, 'en');
      expect(card.rank).toMatchObject({ name, discountPct: discount });
      expect(card.progressPercent).toBe(percent);
      expect(card.qualifyingPurchases).toBe(points);
    },
  );
  it('shows one purchase to Gold at the midpoint and no invented tier for single-tier merchants', () => {
    expect(membershipPresentation(brand, fixtureTiers, 0, 'en').progressText).toBe(
      '0 of 2 purchases to Silver',
    );
    expect(membershipPresentation(brand, fixtureTiers, 3, 'en').progressText).toBe(
      '1 of 2 purchases to Gold',
    );
    expect(membershipPresentation(brand, fixtureTiers, 3, 'en').remainingText).toContain(
      '1 purchase to Gold',
    );
    const single = membershipPresentation(brand, fixtureTiers.slice(0, 1), 0, 'en');
    expect(single.progressPercent).toBe(100);
    expect(single.progressText).toBe('15% off all drinks');
    expect(single.remainingText).not.toContain('next');
    expect(membershipPresentation(brand, fixtureTiers, 4, 'en').progressText).toBe(
      'Highest tier reached',
    );
  });
  it('preserves readable foreground and meter contrast, including identical admin colors', () => {
    const card = membershipPresentation(
      { ...brand, cardBackgroundColor: '#FFFFFF', cardAccentColor: '#FFFFFF' },
      fixtureTiers,
      3,
      'ar',
    );
    expect(card.accent).not.toBe('#FFFFFF');
    expect(card.foreground).not.toBe('#FFFFFF');
    expect(card.qualifyingText).toContain(new Intl.NumberFormat('ar').format(3));
    expect(card.remainingText).toContain('Gold');
  });
});
