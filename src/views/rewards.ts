import type { Prisma } from '@prisma/client';
import type { StaffIdentity } from '../auth/session.js';
import { money } from '../commerce/schemas.js';
import type { Language } from '../i18n/index.js';
import { rewardMessages } from '../i18n/rewards.js';
import { escapeHtml as e } from './html.js';
import { cashierMessages } from '../cashier/messages.js';
import type { confirmationHistory } from '../cashier/service.js';
import { workspacePage } from './workspace.js';

function shell(
  staff: StaffIdentity,
  lang: Language,
  current: 'loyalty' | 'purchases',
  body: string,
) {
  return workspacePage(
    staff,
    lang,
    current,
    `<section class="v2-workspace" data-rewards-config="${e(JSON.stringify({ csrfToken: staff.csrfToken, staffId: staff.id, restaurantId: staff.restaurantId, lang, messages: rewardMessages[lang] }))}">${body}</section>`,
    ['/assets/rewards.js', '/assets/visit-history.js'],
  );
}

type PurchaseHistory = Prisma.PurchaseGetPayload<{
  include: {
    lines: true;
    refunds: { include: { lines: true } };
    pass: { include: { customer: true } };
  };
}>;
export function purchasesPage(
  staff: StaffIdentity,
  lang: Language,
  purchases: PurchaseHistory[],
  offset: number,
  visits: Awaited<ReturnType<typeof confirmationHistory>> = [],
) {
  const t = rewardMessages[lang];
  const c = cashierMessages[lang];
  const visitConfig = e(
    JSON.stringify({
      csrfToken: staff.csrfToken,
      staffId: staff.id,
      merchantId: staff.restaurantId,
      lang,
      failed: c.failed,
      uncertain: c.uncertain,
    }),
  );
  const visitRecords = `<section data-visit-history="${visitConfig}"><h2>${c.visitHistory}</h2><p>${c.voidNote}</p><p data-void-feedback role="status"></p><button class="secondary-button" type="button" data-retry-void hidden>${c.voidRetry}</button>${visits.map((v) => `<article class="v2-panel" data-loyalty-confirmation="${v.id}"><h3>${e(v.customerName)} · ${v.discountPct}%</h3>${v.verificationMode === 'TEST' ? `<p>${c.testing}</p>` : ''}<p>${e(v.grantedTier)} · ${e(v.createdAt.toISOString())} · ${e(v.staffName)}</p>${v.voidHistory.length ? `<p>${c.voided}</p>${v.voidHistory.map((x) => `<p>${e(x.reason)} · ${e(x.createdAt.toISOString())}</p>`).join('')}` : `<form class="v2-form" data-void-confirmation="${v.id}"><label>${c.voidReason}<input name="reason" minlength="3" maxlength="300" required></label><button class="secondary-button" type="submit">${c.void}</button></form>`}</article>`).join('') || '<p>—</p>'}</section>`;

  const records = purchases
    .map((p) => {
      const returned = new Map<string, number>();
      for (const r of p.refunds)
        for (const l of r.lines)
          returned.set(l.purchaseLineId, (returned.get(l.purchaseLineId) ?? 0) + l.quantity);
      const complete = p.lines.every((l) => l.quantity === returned.get(l.id));
      const saved =
        p.result && typeof p.result === 'object' && !Array.isArray(p.result) ? p.result : {};
      const discountPct =
        typeof saved.appliedDiscountPct === 'number' ? `${saved.appliedDiscountPct}% · ` : '';
      return `<article class="v2-panel"><h2>${e(p.pass.customer.name)} · ${e(money(p.totalMinor, p.currency, lang))}</h2><small>${e(p.createdAt.toISOString())}</small>
      <dl><dt>${t.subtotal}</dt><dd>${e(money(p.subtotalMinor, p.currency, lang))}</dd><dt>${t.discountUsed}</dt><dd>${discountPct}${e(money(p.discountMinor, p.currency, lang))}</dd><dt>${t.paid}</dt><dd>${e(money(p.totalMinor, p.currency, lang))}</dd><dt>${t.status}</dt><dd>${complete ? t.fullyRefunded : p.refunds.length ? t.partiallyRefunded : t.notRefunded}</dd></dl>
      <ul>${p.lines.map((l) => `<li>${e(l.name)} ${e(l.variant)} · ${l.quantity} × ${e(money(l.unitPriceMinor, p.currency, lang))}</li>`).join('')}</ul>
      <form class="v2-form refund-form" data-purchase-id="${p.id}">
      ${p.lines.map((l) => `<label>${e(l.name)} ${e(l.variant)} · ${t.refunded}: ${returned.get(l.id) ?? 0}/${l.quantity}<input type="number" data-line="${l.id}" aria-label="${t.quantity}: ${e(l.name)}" min="0" max="${l.quantity - (returned.get(l.id) ?? 0)}" step="1" value="0" ${complete ? 'disabled' : ''}></label>`).join('')}
      ${complete ? `<p>${t.refunded}</p>` : `<label>${t.reason}<input name="reason" minlength="3" maxlength="300" required></label><button class="secondary-button quote-refund" type="button">${t.quoteRefund}</button><p class="refund-quote" role="status"></p><button class="primary-button" type="submit" disabled>${t.confirmRefund}</button>`}<p class="v2-result" role="status"></p></form>
      ${p.refunds.map((r) => `<p>${t.refunded}: ${e(money(r.totalMinor, p.currency, lang))} · ${e(r.reason)}</p>`).join('')}</article>`;
    })
    .join('');
  return shell(
    staff,
    lang,
    'purchases',
    `<h1>${t.purchases}</h1><p>${t.refundPolicy}</p><section id="pending-refund" class="v2-panel" hidden><p>${t.uncertain}</p><button id="retry-refund" class="primary-button" type="button">${t.retryRefund}</button><p id="pending-refund-result" role="status"></p></section>${visitRecords}<h2>${c.financial}</h2>${records || `<p>${t.noPurchases}</p>`}<nav class="v2-pagination">${offset ? `<a href="?lang=${lang}&offset=${Math.max(0, offset - 25)}">←</a>` : ''}${purchases.length === 25 || visits.length === 25 ? `<a href="?lang=${lang}&offset=${offset + 25}">→</a>` : ''}</nav>`,
  );
}
