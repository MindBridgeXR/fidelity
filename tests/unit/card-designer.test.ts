import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { cardSettingsSchema } from '../../src/cards/settings.js';
import { cardThemes, stampIcons } from '../../src/cards/themes.js';
import { renderStrip } from '../../src/render/strip.js';
import { contrastingText } from '../../src/render/colors.js';

const valid = {
  revision: 0,
  programName: 'Café Club',
  cardTagline: 'Every visit counts.',
  cardTheme: 'botanical',
  stampIcon: 'cup',
  stampCount: 8,
  logo: { action: 'keep' },
  tiers: [
    { name: 'Member', minPoints: 0, discountPct: 15, color: '#284638' },
    { name: 'Gold', minPoints: 10, discountPct: 20, color: '#aabbcc' },
  ],
};

describe('card designer settings', () => {
  it('normalizes labels/colors and retains qualifying purchase thresholds', () => {
    const result = cardSettingsSchema.parse({ ...valid, programName: '  Café Club  ' });
    expect(result.programName).toBe('Café Club');
    expect(result.tiers[1]).toMatchObject({ minPoints: 10, color: '#AABBCC' });
  });
  it.each([
    { programName: '' },
    { cardTheme: 'unknown' },
    { stampIcon: 'script' },
    { stampCount: 25 },
    { cardTagline: 'x'.repeat(161) },
    { logo: { action: 'replace', assetId: 'invalid' } },
    { logo: { action: 'keep', url: 'https://attacker.example/logo.svg' } },
    { tiers: [] },
    { tiers: Array(9).fill(valid.tiers[0]) },
    { tiers: [{ ...valid.tiers[0], discountPct: 10 }] },
    { tiers: [{ ...valid.tiers[0], minPoints: 1 }] },
    { tiers: [valid.tiers[0], { ...valid.tiers[1], name: 'member' }] },
    { tiers: [valid.tiers[0], { ...valid.tiers[1], minPoints: 0 }] },
    {
      tiers: [
        ...valid.tiers,
        { name: 'Platinum', minPoints: 20, discountPct: 5, color: '#000000' },
      ],
    },
  ])('rejects invalid or ambiguous settings', (change) => {
    expect(cardSettingsSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });
  it('renders six distinct themes with the same underlying color', async () => {
    const images = await Promise.all(
      cardThemes.map((theme) =>
        renderStrip({
          stampCount: 8,
          filled: 4,
          theme: theme.id,
          filledColor: '#FFFFFF',
          emptyColor: '#7D9080',
          bgColor: '#284638',
        }),
      ),
    );
    expect(
      new Set(images.map((image) => createHash('sha256').update(image).digest('hex'))).size,
    ).toBe(6);
    for (const image of images)
      expect(await sharp(image).metadata()).toMatchObject({
        width: 1125,
        height: 432,
        format: 'png',
      });
  });
  it('renders distinct preset stamp silhouettes', async () => {
    const images = await Promise.all(
      Object.values(stampIcons).map((iconSvg) =>
        renderStrip({
          stampCount: 8,
          filled: 4,
          iconSvg,
          filledColor: '#FFFFFF',
          emptyColor: '#7D9080',
          bgColor: '#284638',
        }),
      ),
    );
    expect(
      new Set(images.map((image) => createHash('sha256').update(image).digest('hex'))).size,
    ).toBe(4);
  });
  it('maintains readable text on medium gray and preset colors', () => {
    expect(contrastingText('#777777')).toBe('#000000');
    expect(contrastingText('#C62828')).toBe('#FFFFFF');
    expect(contrastingText('#F9A825')).toBe('#18251E');
  });
});
