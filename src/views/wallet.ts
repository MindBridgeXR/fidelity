import { messages, type Language } from '../i18n/index.js';
import type { WalletMode } from '../wallet/update.js';
import { escapeHtml as e } from './html.js';

export interface CardWalletOptions {
  googleMode: WalletMode;
  appleMode: WalletMode;
  userAgent?: string;
  merchantSlug?: string;
  preview?: 'google' | 'apple';
}

export function walletPanel(token: string, lang: Language, options: CardWalletOptions): string {
  const t = messages[lang];
  if (options.preview)
    return `<div class="wallet-actions"><p class="wallet-mock-note" role="status">${t.walletMockNotice}</p><a class="secondary-button wallet-link" href="/card/${e(token)}?lang=${lang}">${t.backToCard}</a></div>`;
  const ios = /iPhone|iPad|iPod|Macintosh.*Mobile/i.test(options.userAgent ?? '');
  const android = /Android/i.test(options.userAgent ?? '');
  const google =
    !ios && options.googleMode !== 'unavailable'
      ? `<a id="google-wallet" class="wallet-link google-wallet-link" href="${options.googleMode === 'mock' ? `/card/${e(token)}/google?lang=${lang}` : `/join/${e(options.merchantSlug ?? '')}?lang=${lang}`}">${options.googleMode === 'mock' ? t.googlePreview : t.addGoogleWallet}</a>`
      : '';
  const apple = !android
    ? `<a id="apple-wallet" class="wallet-link secondary-button" href="${options.appleMode === 'mock' ? `/card/${e(token)}/apple.pkpass?lang=${lang}` : `/join/${e(options.merchantSlug ?? '')}?lang=${lang}`}">${options.appleMode === 'mock' ? t.applePreview : t.addAppleWallet}</a>`
    : '';
  const note =
    options.googleMode === 'mock'
      ? t.walletMockNotice
      : options.googleMode === 'unavailable'
        ? t.googleUnavailable
        : t.googleReady;
  const appleNote =
    options.appleMode === 'live'
      ? t.appleReady
      : options.appleMode === 'unavailable'
        ? t.appleUnavailable
        : t.walletMockNotice;
  return `<div class="wallet-actions">${google}${apple}${!ios ? `<p class="wallet-note">${note}</p>` : ''}${!android && !(options.appleMode === 'mock' && !ios && options.googleMode === 'mock') ? `<p class="wallet-note">${appleNote}</p>` : ''}</div>`;
}
