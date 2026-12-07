import type { StaffIdentity } from '../auth/session.js';
import { messages, type Language } from '../i18n/index.js';
import { escapeHtml as e, page } from './html.js';
import { icon, type IconName } from './icons.js';

export function languageSwitcher(lang: Language) {
  return `<nav class="workspace-language" aria-label="${messages[lang].language}"><a href="?lang=en" lang="en" ${lang === 'en' ? 'aria-current="true"' : ''}>EN</a><a href="?lang=ar" lang="ar" ${lang === 'ar' ? 'aria-current="true"' : ''}>العربية</a></nav>`;
}
export type WorkspaceSection =
  | 'scan'
  | 'stats'
  | 'design'
  | 'menu'
  | 'team'
  | 'platform'
  | 'loyalty'
  | 'purchases'
  | 'wallets'
  | 'billing'
  | 'customers'
  | 'merchants'
  | 'audit';
export function workspacePage(
  staff: StaffIdentity,
  lang: Language,
  current: WorkspaceSection,
  content: string,
  scripts: string[] = [],
) {
  const t = messages[lang],
    ar = lang === 'ar',
    master = staff.role === 'MASTER_ADMIN';
  const label = (en: string, arabic: string) => (ar ? arabic : en);
  const labels: Record<WorkspaceSection, string> = {
    stats: label('Dashboard', 'لوحة المعلومات'),
    scan: label('Card Scanner', 'ماسح البطاقات'),
    design: t.cardDesigner,
    menu: label('Menu', 'قائمة المشروبات'),
    team: label('Staff and access', 'الموظفون والصلاحيات'),
    platform: label('Overview', 'نظرة عامة'),
    merchants: label('Merchants', 'التجار'),
    customers: label('End users', 'المستخدمون النهائيون'),
    loyalty: label('Loyalty programs', 'برامج الولاء'),
    billing: label('Subscriptions and plans', 'الاشتراكات والخطط'),
    purchases: label('Purchases and refunds', 'المشتريات والاستردادات'),
    wallets: label('Wallet operations', 'عمليات المحافظ'),
    audit: label('Audit log', 'سجل التدقيق'),
  };
  const link = (href: string, key: WorkspaceSection, glyph: IconName) =>
    `<a href="${href}?lang=${lang}" ${current === key ? 'aria-current="page"' : ''}>${icon(glyph)}<span>${labels[key]}</span></a>`;
  const masterItems: [WorkspaceSection, string, IconName][] = [
    ['platform', '/platform', 'grid'],
    ['merchants', '/platform/merchants', 'cup'],
    ['customers', '/platform/end-users', 'users'],
    ['loyalty', '/platform/loyalty', 'cup'],
    ['billing', '/platform/subscriptions', 'chart'],
    ['purchases', '/platform/purchases', 'chart'],
    ['team', '/platform/staff', 'users'],
    ['wallets', '/platform/wallets', 'clock'],
    ['audit', '/platform/audit', 'shield'],
  ];
  const navigation = master
    ? masterItems.map(([key, path, glyph]) => link(path, key, glyph)).join('')
    : link('/staff/stats', 'stats', 'grid') +
      link('/staff/scan', 'scan', 'scan') +
      (staff.role === 'MERCHANT' ? link('/staff/design', 'design', 'palette') : '');
  let context = '';
  const scoped = master && staff.restaurantId;
  if (scoped) {
    const base = `/platform/merchants/${staff.restaurantId}`;
    const tabs: [string, string][] = [
      ['', label('Business profile', 'الملف التجاري')],
      ['billing', labels.billing],
      ['loyalty', labels.loyalty],
      ['design', labels.design],
      ['scan', labels.scan],
      ['menu', labels.menu],
      ['customers', labels.customers],
      ['purchases', labels.purchases],
      ['team', labels.team],
      ['wallets', labels.wallets],
      ['audit', labels.audit],
    ];
    context = `<section class="merchant-context"><small>${label('Merchant workspace', 'مساحة التاجر')}</small><h2>${e(staff.restaurantName)}</h2><nav aria-label="${label('Merchant management', 'إدارة التاجر')}">${tabs.map(([path, name]) => `<a href="${base}${path ? '/' + path : ''}?lang=${lang}">${name}</a>`).join('')}</nav></section>`;
    content = content
      .replaceAll('/api/staff/', `/api/platform/merchants/${staff.restaurantId}/`)
      .replaceAll('/staff/', `${base}/`);
    // Session logout and public invitation links are never merchant-scoped mutations.
    content = content
      .replaceAll(`${base}/accept`, '/staff/accept')
      .replaceAll(`${base}/login`, '/staff/login');
  }
  const title = labels[current],
    home = master ? '/platform' : '/staff/stats';
  return page(
    title,
    lang,
    `<div class="workspace-shell" ${scoped ? `data-merchant-scope="${staff.restaurantId}"` : ''}>
    <aside class="workspace-sidebar"><a class="workspace-brand" href="${home}?lang=${lang}"><span class="workspace-brand-mark">f.</span>${t.appName}<span class="brand-dot">●</span></a><span class="mobile-restaurant-name">${e(master ? label('Company administration', 'إدارة الشركة') : staff.restaurantName)}</span>
      <div class="workspace-switcher"><span class="restaurant-avatar">${icon(master ? 'shield' : 'cup')}</span><span><small>${master ? label('Master administration', 'الإدارة الرئيسية') : t.workspaceLabel}</small><strong>${e(master ? 'Fidelity' : staff.restaurantName)}</strong></span></div>
      <nav class="workspace-nav" aria-label="${t.staffArea}">${navigation}</nav>
      <div class="sidebar-footer">${icon('shield')}<div><strong>${t.privateWorkspace}</strong><small>${master ? label('Platform management', 'إدارة المنصة') : t.restaurantOnly}</small></div></div>
    </aside><div class="workspace-main"><header class="workspace-topbar"><div class="workspace-breadcrumb">${master ? label('Company administration', 'إدارة الشركة') : e(staff.restaurantName)}<span>/</span><strong>${title}</strong></div><div class="workspace-topbar-actions">${languageSwitcher(lang)}<span class="staff-avatar" title="${e(staff.name)}">${e(Array.from(staff.name)[0] ?? 'F')}</span><form action="/staff/logout?lang=${lang}" method="post"><input type="hidden" name="csrfToken" value="${e(staff.logoutCsrfToken ?? staff.csrfToken)}"><button class="icon-button" type="submit" aria-label="${t.signOut}">${icon('logout')}</button></form></div></header>
      <div class="workspace-content">${context}${content}</div><div class="workspace-footer"><span>${t.tagline}</span><span>${e(staff.restaurantName)}</span></div></div></div>`,
    {
      bodyClass:
        current === 'design' || current === 'loyalty'
          ? 'staff-app designer-workspace'
          : 'staff-app',
      scripts: ['/assets/staff-ui.js', ...scripts].map((path) => `${path}?v=cashier-19`),
      head: `<link rel="stylesheet" href="/assets/staff.css"><link rel="stylesheet" href="/assets/v2.css"><link rel="stylesheet" href="/assets/master.css">${current === 'design' || current === 'loyalty' ? '<link rel="stylesheet" href="/assets/designer.css"><link rel="stylesheet" href="/assets/membership.css?v=2">' : ''}<link rel="manifest" href="/staff/manifest.webmanifest?lang=${lang}"><meta name="theme-color" content="#112820">`,
    },
  );
}
