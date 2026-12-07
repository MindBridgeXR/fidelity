import { z } from 'zod';

// Onboarding icons are self-contained SVG shapes, not documents with external resources.
const allowedTags = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'rect',
  'ellipse',
  'line',
  'polyline',
  'polygon',
]);
export const iconSvgSchema = z
  .string()
  .max(20000)
  .refine((svg) => {
    if (!/^\s*<svg\s[^>]*>[\s\S]*<\/svg>\s*$/.test(svg)) return false;
    if (/<!|<\?|href\s*=|url\s*\(|\bon\w+\s*=|\bstyle\s*=|&/i.test(svg)) return false;
    return [...svg.matchAll(/<\/?([\w:-]+)/g)].every((match) => allowedTags.has(match[1]!));
  }, 'Use a self-contained SVG with basic shapes only (no scripts, styles or external references).');

export const defaultIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M12 22h32v22c0 9-32 9-32 0Z" fill="white"/>
  <path d="M44 25h5c13 0 13 17 0 17h-5M8 55h42M22 8v7M32 6v9" fill="none" stroke="white" stroke-width="4" stroke-linecap="round"/>
</svg>`;
