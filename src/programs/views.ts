import type { StaffIdentity } from '../auth/session.js';
import type { Language } from '../i18n/index.js';
import { workspacePage } from '../views/workspace.js';
import { escapeHtml as e } from '../views/html.js';
import type { TierProgram, ProgramRules } from './service.js';
import type { programDetail, listPrograms } from './service.js';
export const L = (lang: Language, en: string, ar: string) => (lang === 'ar' ? ar : en);
function shell(staff: StaffIdentity, lang: Language, body: string) {
  return workspacePage(
    staff,
    lang,
    'loyalty',
    `<section class="v2-workspace" data-program-config="${e(JSON.stringify({ csrfToken: staff.csrfToken, lang, review: L(lang, 'Review affected merchants and tier changes before confirming.', 'راجع التجار المتأثرين وتغييرات المستويات قبل التأكيد.'), saved: L(lang, 'Saved.', 'تم الحفظ.'), confirm: L(lang, 'Confirm changes', 'تأكيد التغييرات'), saveFirst: L(lang, 'Save the draft before previewing publication.', 'احفظ المسودة قبل معاينة النشر.') }))}">${body}<section id="program-review" class="v2-panel" hidden aria-live="polite"></section><p id="program-feedback" role="status"></p></section>`,
    ['/assets/programs.js'],
  );
}
const hidden = (name: string, value: string | number) =>
  `<input name="${name}" type="hidden" value="${e(value)}">`;
function draftForm(lang: Language, program?: TierProgram) {
  const tiers = program?.tiers ?? [
    { name: 'Member', minPoints: 0, discountPct: 15, color: '#284638' },
  ];
  return `<form class="v2-form" data-program-action="draft" action="/api/platform/programs${program ? '/' + program._id + '/draft' : ''}">${hidden('expectedDraftRevision', program?.draftRevision ?? 0)}<label>${L(lang, 'Program name', 'اسم البرنامج')}<input name="name" value="${e(program?.name ?? '')}" maxlength="120" required></label><label>${L(lang, 'Description', 'الوصف')}<textarea name="description" maxlength="1000">${e(program?.description ?? '')}</textarea></label><div data-tier-editor data-tiers="${e(JSON.stringify(tiers))}"></div><button type="button" class="secondary-button" data-add-tier>${L(lang, 'Add tier', 'إضافة مستوى')}</button><p>${L(lang, 'Starting tier: zero purchases and 15%. Additional integer thresholds and discounts must strictly increase. Save creates a draft only.', 'المستوى الأول: صفر مشتريات وخصم 15٪. يجب زيادة الحدود والخصومات الصحيحة تدريجياً. الحفظ ينشئ مسودة فقط.')}</p><button class="primary-button" type="submit">${L(lang, 'Save draft', 'حفظ المسودة')}</button></form>`;
}
const rules = (tiers: ProgramRules) =>
  tiers
    .map(
      (t) =>
        `<p><strong>${e(t.name)}</strong> · ${t.minPoints} · ${t.discountPct}% <span style="color:${e(t.color)}">●</span></p>`,
    )
    .join('');
export function programsPage(
  staff: StaffIdentity,
  lang: Language,
  data: Awaited<ReturnType<typeof listPrograms>>,
  offset: number,
  q: string,
) {
  return shell(
    staff,
    lang,
    `<h1>${L(lang, 'Loyalty programs', 'برامج الولاء')}</h1><p>${L(lang, 'Programs share tier rules, never customer progress. Subscription plans remain separate.', 'تشارك البرامج قواعد المستويات وليس تقدم العملاء. خطط الاشتراك منفصلة.')}</p><form class="master-filters"><input type="hidden" name="lang" value="${lang}"><label>${L(lang, 'Search', 'بحث')}<input name="q" value="${e(q)}"></label><button class="primary-button">${L(lang, 'Search', 'بحث')}</button></form>${data.programs.map((p) => `<article class="v2-panel"><h2><a href="/platform/loyalty/${p._id}?lang=${lang}">${e(p.name)}</a></h2><p>${p.status} · ${L(lang, 'Published revision', 'مراجعة منشورة')}: ${p.publishedRevision} · ${L(lang, 'Assigned merchants', 'التجار المعينون')}: ${p.assignedMerchants}</p><p>${e(p.description)}</p></article>`).join('') || `<p>${L(lang, 'No programs yet.', 'لا توجد برامج بعد.')}</p>`}<nav>${offset ? `<a href="?offset=${Math.max(0, offset - 25)}&q=${encodeURIComponent(q)}&lang=${lang}">${L(lang, 'Previous', 'السابق')}</a>` : ''} ${offset + 25 < data.total ? `<a href="?offset=${offset + 25}&q=${encodeURIComponent(q)}&lang=${lang}">${L(lang, 'Next', 'التالي')}</a>` : ''}</nav><details class="v2-panel"><summary>${L(lang, 'Create program', 'إنشاء برنامج')}</summary>${draftForm(lang)}</details>`,
  );
}
export function assignmentForm(
  lang: Language,
  programs: { _id: string; name: string; publishedRevision: number }[],
  merchants: { id: string; name: string }[],
  current?: string | null,
  scopedId?: string,
) {
  const action = scopedId
    ? `/api/platform/merchants/${scopedId}/program`
    : '/api/platform/program-assignments';
  return `<form class="v2-form" data-program-action="assign" action="${action}"><label>${L(lang, 'Published program', 'البرنامج المنشور')}<select name="programId" required>${programs.map((p) => `<option value="${p._id}" ${p._id === current ? 'selected' : ''}>${e(p.name)} · ${L(lang, 'Revision', 'المراجعة')} ${p.publishedRevision}</option>`).join('')}</select></label>${scopedId ? '' : `<label>${L(lang, 'Merchants (select one or more; other assignments are unchanged)', 'التجار (اختر واحداً أو أكثر؛ لا تتغير التعيينات الأخرى)')}<select name="merchantIds" multiple size="8" required>${merchants.map((m) => `<option value="${m.id}">${e(m.name)}</option>`).join('')}</select></label>`}<p>${L(lang, 'Lifetime qualifying purchases and membership identities are preserved. Preview the resulting tiers before applying.', 'تُحفظ المشتريات المؤهلة ومعرّفات العضوية. عاين المستويات الناتجة قبل التطبيق.')}</p><button type="submit" class="primary-button">${L(lang, 'Preview assignment', 'معاينة التعيين')}</button></form>`;
}
export function programPage(
  staff: StaffIdentity,
  lang: Language,
  data: Awaited<ReturnType<typeof programDetail>>,
  merchants: { id: string; name: string }[],
  published: TierProgram[],
) {
  const p = data.program;
  return shell(
    staff,
    lang,
    `<p><a href="/platform/loyalty?lang=${lang}">${L(lang, 'All programs', 'جميع البرامج')}</a></p><h1>${e(p.name)}</h1><p>${p.status} · ${L(lang, 'Published revision', 'المراجعة المنشورة')} ${p.publishedRevision} · ${L(lang, 'Draft revision', 'مراجعة المسودة')} ${p.draftRevision}</p><h2>${L(lang, 'Assigned merchants', 'التجار المعينون')} (${data.merchants.length})</h2>${data.merchants.map((m) => `<p><a href="/platform/merchants/${m.id}/loyalty?lang=${lang}">${e(m.name)}</a> · ${m.activeTierProgramRevision}</p>`).join('') || '<p>—</p>'}${data.revision ? `<details class="v2-panel"><summary>${L(lang, 'Current immutable published rules', 'القواعد المنشورة الثابتة الحالية')}</summary><h3>${e(data.revision.name)}</h3><p>${e(data.revision.description)}</p>${rules(data.revision.tiers)}</details>` : ''}${p.status !== 'ARCHIVED' ? `<article class="v2-panel"><h2>${L(lang, 'Edit draft', 'تحرير المسودة')}</h2>${draftForm(lang, p)}</article><form data-program-action="publish" action="/api/platform/programs/${p._id}/publish">${hidden('expectedDraftRevision', p.draftRevision)}${hidden('expectedPublishedRevision', p.publishedRevision)}<button class="primary-button" type="submit">${L(lang, 'Preview publication', 'معاينة النشر')}</button></form>` : ''}<article class="v2-panel"><form data-program-action="duplicate" action="/api/platform/programs/${p._id}/duplicate"><button class="secondary-button">${L(lang, 'Duplicate as draft', 'نسخ كمسودة')}</button></form>${p.status !== 'ARCHIVED' ? `<form data-program-action="archive" action="/api/platform/programs/${p._id}/archive">${hidden('expectedDraftRevision', p.draftRevision)}<button class="secondary-button" ${data.merchants.length ? 'disabled' : ''}>${L(lang, 'Archive unused program', 'أرشفة البرنامج غير المستخدم')}</button></form>` : ''}</article>${p.status === 'PUBLISHED' ? `<article class="v2-panel"><h2>${L(lang, 'Assign published program', 'تعيين البرنامج المنشور')}</h2>${assignmentForm(lang, published, merchants, p._id)}</article>` : ''}`,
  );
}
export function merchantProgramPage(
  staff: StaffIdentity,
  lang: Language,
  active: Awaited<ReturnType<typeof programDetail>> | null,
  published: TierProgram[],
) {
  return shell(
    staff,
    lang,
    `<h1>${L(lang, 'Active loyalty program', 'برنامج الولاء النشط')}</h1>${active ? `<article class="v2-panel"><h2><a href="/platform/loyalty/${active.program._id}?lang=${lang}">${e(active.revision?.name ?? active.program.name)}</a></h2><p>${L(lang, 'Published revision', 'المراجعة المنشورة')}: ${active.revision?.revision}</p>${active.revision ? rules(active.revision.tiers) : ''}</article>` : `<p>${L(lang, 'No independent program linked. Run the reviewed transition before managing legacy rules.', 'لم يتم ربط برنامج مستقل. نفذ الانتقال المراجع قبل إدارة القواعد السابقة.')}</p>`}<article class="v2-panel"><h2>${L(lang, 'Change active program', 'تغيير البرنامج النشط')}</h2>${assignmentForm(lang, published, [], active?.program._id, staff.restaurantId!)}</article>`,
  );
}
