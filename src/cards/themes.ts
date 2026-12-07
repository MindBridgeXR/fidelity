import { z } from 'zod';
import { defaultIcon } from '../render/defaultIcon.js';

export const cardThemeSchema = z.enum([
  'classic',
  'botanical',
  'midnight',
  'sunset',
  'ocean',
  'minimal',
]);
export type CardTheme = z.infer<typeof cardThemeSchema>;
export const stampIconSchema = z.enum(['cup', 'bean', 'star', 'heart', 'custom']);
export type StampIcon = z.infer<typeof stampIconSchema>;

export const cardThemes = [
  {
    id: 'classic',
    nameKey: 'themeClassic',
    descriptionKey: 'themeClassicDetail',
    palette: ['#B63333', '#8D6E63', '#607D8B', '#C18B2F'],
  },
  {
    id: 'botanical',
    nameKey: 'themeBotanical',
    descriptionKey: 'themeBotanicalDetail',
    palette: ['#234F3C', '#42765A', '#748E56', '#B5CA96'],
  },
  {
    id: 'midnight',
    nameKey: 'themeMidnight',
    descriptionKey: 'themeMidnightDetail',
    palette: ['#172444', '#363665', '#5D4D81', '#C4AF80'],
  },
  {
    id: 'sunset',
    nameKey: 'themeSunset',
    descriptionKey: 'themeSunsetDetail',
    palette: ['#95463B', '#BF6850', '#D28A56', '#F0C58E'],
  },
  {
    id: 'ocean',
    nameKey: 'themeOcean',
    descriptionKey: 'themeOceanDetail',
    palette: ['#135969', '#277C87', '#559DA2', '#B1D6CB'],
  },
  {
    id: 'minimal',
    nameKey: 'themeMinimal',
    descriptionKey: 'themeMinimalDetail',
    palette: ['#EAE7DF', '#D2D8CF', '#A9B5AD', '#33443C'],
  },
] as const satisfies readonly {
  id: CardTheme;
  nameKey: string;
  descriptionKey: string;
  palette: readonly string[];
}[];

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`;
export const stampIcons: Record<Exclude<StampIcon, 'custom'>, string> = {
  cup: defaultIcon,
  bean: svg(
    '<path fill="white" fill-rule="evenodd" d="M32 4a22 28 0 1 1 0 56a22 28 0 1 1 0-56ZM35 7C15 26 44 34 27 57L31 59C53 35 24 27 39 9Z"/>',
  ),
  star: svg('<path d="m32 4 8 18 20 2-15 14 4 21-17-11-17 11 4-21L4 24l20-2Z" fill="white"/>'),
  heart: svg('<path d="M32 56 8 33C-9 12 17-4 32 15 47-4 73 12 56 33Z" fill="white"/>'),
};

/** Decorative shapes use only trusted templates; user colors are validated upstream. */
export function themeDecoration(theme: CardTheme, ink: string): string {
  if (theme === 'classic') return '';
  let art = '';
  if (theme === 'botanical')
    art =
      '<path d="M0 432Q140 130 340 0M900 432Q970 270 1125 240" fill="none" stroke-width="3"/><g transform="rotate(-30 130 170)"><ellipse cx="70" cy="170" rx="80" ry="25"/><ellipse cx="170" cy="90" rx="70" ry="23"/><ellipse cx="35" cy="290" rx="90" ry="27"/></g><ellipse cx="1080" cy="370" rx="75" ry="22" transform="rotate(-35 1080 370)"/>';
  if (theme === 'midnight')
    art =
      Array.from(
        { length: 35 },
        (_, i) =>
          `<circle cx="${(i * 173 + 41) % 1125}" cy="${(i * 97 + 23) % 432}" r="${(i % 3) + 1}"/>`,
      ).join('') +
      '<circle cx="1060" cy="25" r="155" fill="none" stroke-width="2"/><circle cx="1060" cy="25" r="185" fill="none" stroke-width="1"/>';
  if (theme === 'sunset')
    art =
      '<g fill="none" stroke-width="22"><path d="M-40 420Q380 20 1200 370"/><path d="M-40 470Q380 70 1200 420"/><path d="M-40 520Q380 120 1200 470"/></g><circle cx="990" cy="45" r="130"/>';
  if (theme === 'ocean')
    art =
      '<g fill="none" stroke-width="3"><path d="M-50 80Q100 10 250 80T550 80T850 80T1150 80M-50 130Q100 60 250 130T550 130T850 130T1150 130M-50 330Q100 260 250 330T550 330T850 330T1150 330M-50 380Q100 310 250 380T550 380T850 380T1150 380"/></g>';
  if (theme === 'minimal')
    art =
      '<g fill="none" stroke-width="2"><rect x="30" y="24" width="1065" height="384" rx="15"/><path d="M0 72h1125M0 360h1125M100 0v432M1025 0v432"/></g>';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1125" height="432"><g fill="${ink}" stroke="${ink}" opacity="${theme === 'midnight' ? '.2' : '.08'}">${art}</g></svg>`;
}
