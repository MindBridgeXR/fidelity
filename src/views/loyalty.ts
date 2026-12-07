import type { StaffIdentity } from '../auth/session.js';
import type { Language } from '../i18n/index.js';
import { messages } from '../i18n/index.js';
import type { DesignerState } from './designer.js';
import { escapeHtml as e } from './html.js';
import { workspacePage } from './workspace.js';

export function loyaltyPage(
  staff: StaffIdentity,
  lang: Language,
  state: DesignerState,
  readOnly = false,
) {
  const t = messages[lang];
  const ar = lang === 'ar';
  if (readOnly)
    return workspacePage(
      staff,
      lang,
      'loyalty',
      `<h1>${ar ? 'برنامج الولاء' : 'Loyalty program'}</h1><p>${messages[lang].managedServiceOnly}</p><div class="review-levels">${state.settings.tiers.map((tier) => `<p><strong>${e(tier.name)}</strong> · ${tier.minPoints} ${t.points} · ${tier.discountPct}%</p>`).join('')}</div>`,
    );
  const labels = {
    title: ar ? 'برنامج الولاء' : 'Loyalty program',
    policy: ar
      ? 'يحصل العميل على خصم 15٪ فور الانضمام. كل عملية شراء مؤكدة تمنح نقطة تقدم واحدة. التقدم مدى الحياة ولا يمكن استبداله بمكافآت.'
      : 'Members receive 15% off immediately. Each confirmed purchase adds one qualifying purchase. Progress lasts for the lifetime of the membership and cannot be redeemed.',
    review: ar ? 'مراجعة التغييرات' : 'Review tier changes',
    publish: ar ? 'نشر المستويات' : 'Publish tiers',
    edit: ar ? 'العودة للتعديل' : 'Back to editing',
    top: ar ? 'أعلى مستوى' : 'Top tier',
    saved: ar
      ? 'تم نشر المستويات وتحديث البطاقات وجدولة تحديثات المحافظ.'
      : 'Tiers published. Customer cards refreshed and wallet updates queued.',
  };
  const config = e(
    JSON.stringify({
      revision: state.settings.revision,
      tiers: state.settings.tiers,
      csrfToken: staff.csrfToken,
      lang,
      labels,
      messages: t,
    }),
  );
  return workspacePage(
    staff,
    lang,
    'loyalty',
    `<section id="loyalty-settings" data-config="${config}">
    <div class="page-heading"><div><h1>${labels.title}</h1><p>${labels.policy}</p></div></div>
    <p>${t.designerBaseNote}</p><p>${t.designerPublishNote}</p>
    <p id="tier-feedback" role="status"></p>
    <form id="tier-form"><div id="tier-editor"><div id="tier-rows" class="level-list"></div><button id="tier-add" type="button" class="subtle-button">${t.designerAddLevel}</button></div>
    <section id="tier-review" hidden><h2>${labels.review}</h2><p>${t.designerLevelsIntro}</p><div id="tier-summary" class="review-levels"></div><p>${t.designerPublishNote}</p></section>
    <div class="wizard-actions"><button id="tier-edit" type="button" class="subtle-button" hidden>${labels.edit}</button><button id="tier-submit" type="submit" class="action-button">${labels.review}</button></div></form>
    <p><a href="/staff/design?lang=${lang}">${t.cardDesigner}</a></p>
  </section>`,
    ['/assets/loyalty.js'],
  );
}
