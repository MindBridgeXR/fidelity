import type { MenuItem, Restaurant, StaffInvitation, StaffUser } from '@prisma/client';
import type { StaffIdentity } from '../auth/session.js';
import type { Language } from '../i18n/index.js';
import { v2Messages } from '../i18n/v2.js';
import { money } from '../commerce/schemas.js';
import { escapeHtml as e, page } from './html.js';
import { workspacePage } from './workspace.js';

const field = (name: string, label: string, value = '', type = 'text', max = 120) =>
  `<label>${e(label)}<input name="${name}" type="${type}" value="${e(value)}" maxlength="${max}" required></label>`;
const select = (name: string, label: string, values: [string, string][], value = '') =>
  `<label>${e(label)}<select name="${name}">${values.map(([id, text]) => `<option value="${id}" ${id === value ? 'selected' : ''}>${e(text)}</option>`).join('')}</select></label>`;
const roles = (lang: Language): [string, string][] => [
  ['MERCHANT', lang === 'ar' ? 'التاجر' : 'Merchant'],
];
const submit = (label: string) =>
  `<button class="primary-button" type="submit">${e(label)}</button>`;
const form = (action: string, content: string) =>
  `<form class="v2-form" data-v2-form action="${action}" method="post">${content}<p class="v2-result" role="status"></p></form>`;

function shell(
  staff: StaffIdentity,
  lang: Language,
  current: 'platform' | 'menu' | 'team',
  content: string,
) {
  return workspacePage(
    staff,
    lang,
    current,
    `<section class="v2-workspace" data-v2-config="${e(JSON.stringify({ csrfToken: staff.csrfToken, lang, messages: v2Messages[lang] }))}"><noscript>${v2Messages[lang].noScript}</noscript>${content}</section>`,
    ['/assets/administration.js'],
  );
}

export function menuPage(
  staff: StaffIdentity,
  lang: Language,
  merchant: Restaurant,
  items: MenuItem[],
  recent: {
    customer: string;
    totalMinor: number;
    currency: string;
    lines: string;
    createdAt: Date;
  }[],
) {
  const v = {
    ...v2Messages[lang],
    customer:
      staff.role === 'MASTER_ADMIN'
        ? lang === 'ar'
          ? 'المستخدم النهائي'
          : 'End user'
        : v2Messages[lang].customer,
  };
  if (staff.role !== 'MASTER_ADMIN')
    return shell(
      staff,
      lang,
      'menu',
      `<h1>${v.menu} · ${e(merchant.name)}</h1><p>${lang === 'ar' ? 'تدير المنصة قائمة المشروبات والأسعار.' : 'The platform manages the drink menu and prices.'}</p>${items.map((item) => `<article class="v2-panel"><h2>${e(item.name)} ${e(item.variant)}</h2><p>${e(money(item.priceMinor, merchant.currency ?? 'QAR', lang))}</p></article>`).join('')}<p><a href="/staff/purchases?lang=${lang}">${lang === 'ar' ? 'المشتريات والاستردادات' : 'Purchases and refunds'}</a></p>`,
    );
  const data = {
    revision: merchant.menuRevision,
    currency: merchant.currency ?? 'QAR',
    items: items.map((i) => ({
      id: i.id,
      name: i.name,
      category: i.category,
      variant: i.variant,
      price: (i.priceMinor / (merchant.currency === 'TND' ? 1000 : 100)).toFixed(
        merchant.currency === 'TND' ? 3 : 2,
      ),
    })),
  };
  return shell(
    staff,
    lang,
    'menu',
    `<h1>${v.menu} · ${e(merchant.name)}</h1><p>${v.legacy}</p><p>${v.published}</p>
    <form id="menu-editor" class="v2-form" data-menu="${e(JSON.stringify(data))}">${select(
      'currency',
      v.currency,
      [
        ['QAR', 'QAR'],
        ['TND', 'TND'],
        ['DZD', 'DZD'],
      ],
      data.currency,
    )}<div id="menu-rows"></div><button id="add-menu-item" class="secondary-button" type="button">${v.add}</button>${submit(v.publish)}<p class="v2-result" role="status"></p></form>
    ${merchant.status === 'DRAFT' ? `<h2>${v.draft}</h2><p>${v.readiness}</p>${staff.role === 'MASTER_ADMIN' ? form(`/api/platform/merchants/${merchant.id}/activate`, submit(v.activate)) : ''}` : ''}
    <h2>${v.recorded}</h2><p>${v.recordedHelp}</p><div class="v2-table"><table><thead><tr><th>${v.customer}</th><th>${v.item}</th><th>${v.total}</th></tr></thead><tbody>${recent.map((p) => `<tr><td>${e(p.customer)}<small>${e(p.createdAt.toISOString())}</small></td><td>${e(p.lines)}</td><td>${e(money(p.totalMinor, p.currency, lang))}</td></tr>`).join('') || `<tr><td>${v.empty}</td></tr>`}</tbody></table></div>`,
  );
}

export function teamPage(
  staff: StaffIdentity,
  lang: Language,
  users: Pick<StaffUser, 'id' | 'name' | 'email' | 'role' | 'disabled'>[],
  invitations: StaffInvitation[],
  readOnly = false,
) {
  const v = v2Messages[lang];
  if (readOnly)
    return shell(
      staff,
      lang,
      'team',
      `<h1>${v.team}</h1><p>${lang === 'ar' ? 'تدير المنصة صلاحيات هذا المطعم.' : 'The platform manages staff access for this merchant.'}</p>${users.map((user) => `<article class="v2-panel"><h2>${e(user.name)}</h2><p>${e(user.email)} · ${e(user.role)} ${user.disabled ? v.disabled : ''}</p></article>`).join('')}`,
    );
  return shell(
    staff,
    lang,
    'team',
    `<h1>${v.team}</h1><p>${v.staffHelp}</p>
    ${users.map((u) => `<article class="v2-panel"><h2>${e(u.name)}</h2><p>${e(u.email)}</p>${form(`/api/staff/team/${u.id}`, `${select('role', v.role, roles(lang), u.role)}<label><input name="disabled" type="checkbox" ${u.disabled ? 'checked' : ''}> ${v.disabled}</label>${submit(v.save)}`)}</article>`).join('')}
    <h2>${v.invite}</h2>${form('/api/staff/invitations', `${field('name', v.name)}${field('email', v.email, '', 'email', 254)}${select('role', v.role, roles(lang))}${submit(v.invite)}`)}
    <h2>${v.pending}</h2>${invitations.map((i) => `<article class="v2-panel"><p>${e(i.name)} · ${e(i.email)}</p>${form(`/api/staff/invitations/${i.id}/revoke`, submit(v.revoke))}</article>`).join('') || `<p>${v.empty}</p>`}`,
  );
}

export function invitationPage(
  lang: Language,
  token: string,
  csrf: string,
  invitation: { name: string; email: string },
  error = '',
) {
  const v = v2Messages[lang];
  return page(
    v.accept,
    lang,
    `<section class="error-page"><h1>${v.accept}</h1><p>${e(invitation.name)} · ${e(invitation.email)}</p>${error ? `<p role="alert">${e(error)}</p>` : ''}<form action="/staff/accept?lang=${lang}" method="post"><input type="hidden" name="token" value="${e(token)}"><input type="hidden" name="csrfToken" value="${e(csrf)}">${field('password', v.password, '', 'password', 72)}<p>${v.passwordHelp}</p>${submit(v.accept)}</form></section>`,
  );
}
