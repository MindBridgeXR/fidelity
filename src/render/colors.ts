export function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
}

export function visibleAccent(background: string, accent: string): string {
  const a = luminance(background),
    b = luminance(accent);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 3
    ? accent
    : contrastingText(background);
}

export function contrastingText(hex: string): string {
  const background = luminance(hex);
  const dark = '#18251E';
  const darkContrast = (background + 0.05) / (luminance(dark) + 0.05);
  const whiteContrast = 1.05 / (background + 0.05);
  if (Math.max(darkContrast, whiteContrast) < 4.5) return '#000000';
  return darkContrast > whiteContrast ? dark : '#FFFFFF';
}

export function mixColors(background: string, foreground: string, amount = 0.28): string {
  return (
    '#' +
    [1, 3, 5]
      .map((offset) => {
        const from = parseInt(background.slice(offset, offset + 2), 16);
        const to = parseInt(foreground.slice(offset, offset + 2), 16);
        return Math.round(from + (to - from) * amount)
          .toString(16)
          .padStart(2, '0');
      })
      .join('')
  );
}
