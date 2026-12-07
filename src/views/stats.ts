import type { StaffIdentity } from '../auth/session.js';
import type { restaurantStats } from '../db/stats.js';
import { enrollmentMessages } from '../enrollment/messages.js';
import { messages, type Language } from '../i18n/index.js';
import { escapeHtml as e } from './html.js';
import { icon, type IconName } from './icons.js';
import { workspacePage } from './workspace.js';

type Stats = Awaited<ReturnType<typeof restaurantStats>>;

function metric(
  id: string,
  title: string,
  value: number,
  label: string,
  glyph: IconName,
  color: string,
  order: number,
  lang: Language,
) {
  return `<article class="metric-card reveal" style="--order:${order}"><div class="metric-top"><span>${title}</span><span class="metric-icon ${color}">${icon(glyph)}</span></div><strong id="${id}" class="metric-value" data-count="${value}">${new Intl.NumberFormat(lang).format(value)}</strong><span class="metric-description">${label}</span></article>`;
}

function activityTable(stats: Stats, lang: Language) {
  const t = messages[lang];
  const time = new Intl.DateTimeFormat(lang, {
    timeZone: stats.timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const rows = stats.recent
    .map(
      (event) =>
        `<tr><td><span class="activity-person"><span class="activity-avatar">${e(Array.from(event.customerName)[0] ?? '?')}</span><strong dir="auto">${e(event.customerName)}</strong></span></td><td data-label="${t.staffColumn}"><bdi>${e(event.staffName)}</bdi></td><td data-label="${t.timeColumn}"><time datetime="${event.createdAt.toISOString()}">${e(time.format(event.createdAt))}</time></td><td><span class="status-chip">${icon('check')}${t.confirmedStatus}</span></td></tr>`,
    )
    .join('');
  return `<div class="table-scroll"><table class="activity-table"><thead><tr><th>${t.customerColumn}</th><th>${t.staffColumn}</th><th>${t.timeColumn}</th><th>${t.statusColumn}</th></tr></thead><tbody id="recent-activity">${rows || `<tr><td colspan="4"><div class="table-empty">${icon('cup')}<strong>${t.noActivity}</strong><span>${t.firstDrinkHint}</span></div></td></tr>`}</tbody></table></div>`;
}

function weeklyChart(stats: Stats, lang: Language) {
  const t = messages[lang];
  const max = Math.max(1, ...stats.weekly.map((day) => day.drinks));
  const weekday = new Intl.DateTimeFormat(lang, { timeZone: 'UTC', weekday: 'short' });
  const n = new Intl.NumberFormat(lang);
  return `<div class="weekly-chart" id="weekly-chart" role="img" aria-label="${t.weeklyActivity}">${stats.weekly.map((day, i) => `<div class="chart-column"><div class="bar-track"><span class="bar-count">${n.format(day.drinks)}</span><div class="chart-bar ${day.drinks ? '' : 'empty'}" style="--bar-height:${(day.drinks / max) * 100}%;--bar-index:${i}"></div></div><span class="bar-label">${e(weekday.format(new Date(`${day.day}T12:00:00Z`)))}</span></div>`).join('')}</div>`;
}

export function statsPage(
  staff: StaffIdentity,
  stats: Stats,
  lang: Language,
  service?: { available: boolean; status: string },
  enrollmentLink?: string,
) {
  const t = messages[lang];
  const last = stats.lastDrinkAt
    ? new Intl.DateTimeFormat(lang, {
        timeZone: stats.timeZone,
        dateStyle: 'medium',
        timeStyle: 'medium',
      }).format(stats.lastDrinkAt)
    : t.noDrinksYet;
  const weeklyTotal = stats.weekly.reduce((sum, day) => sum + day.drinks, 0);
  const config = e(JSON.stringify({ lang, timeZone: stats.timeZone, messages: t }));
  const content = `<section id="admin-dashboard" data-config="${config}">
    <div class="page-heading reveal"><div><div class="section-kicker">${t.restaurantActivity}</div><h1>${t.overviewTitle}</h1><p>${t.overviewIntro}</p></div><a class="action-button" href="/staff/scan?lang=${lang}">${icon('scan')}${t.openScanner}</a></div>
    <div class="metrics-grid">
      ${metric('drinks-today', t.drinksToday, stats.today, t.localDayHint, 'cup', 'mint', 1, lang)}
      ${metric('total-customers', t.totalCustomers, stats.customers, t.registeredMembers, 'users', 'blue', 2, lang)}
      ${metric('total-drinks', t.totalDrinks, stats.totalDrinks, t.allTimeActivity, 'chart', 'violet', 3, lang)}
      <article class="metric-card reveal" style="--order:4"><div class="metric-top"><span>${t.lastDrink}</span><span class="metric-icon amber">${icon('clock')}</span></div><div class="last-drink-value" id="last-drink">${e(last)}</div><span class="metric-description"><bdi>${e(stats.timeZone)}</bdi></span></article>
    </div>
    <div class="dashboard-middle"><section class="dashboard-panel reveal" style="--order:5"><div class="panel-heading"><div><h2>${t.weeklyActivity}</h2><p>${t.lastSevenDays}</p></div><span class="period-chip">${icon('chart')}<b id="weekly-total">${new Intl.NumberFormat(lang).format(weeklyTotal)}</b> ${t.drinks}</span></div>${weeklyChart(stats, lang)}</section>
      <aside class="welcome-panel reveal" style="--order:6"><span class="welcome-icon">${icon('users')}</span><span class="section-kicker">${t.growCommunity}</span><h2>${t.inviteTitle}</h2><p>${t.inviteIntro}</p><a href="${e(enrollmentLink ?? `/join/${staff.restaurantSlug}`)}?lang=${lang}" target="_blank" rel="noopener" class="light-button">${t.enrollmentPage}${icon('external')}</a><p><a href="/staff/enrollment-qr.png" class="light-button">${enrollmentMessages[lang].downloadQr}</a></p><p class="enrollment-link" dir="ltr">${e(enrollmentLink ?? `/join/${staff.restaurantSlug}`)}</p></aside></div>
    <section class="dashboard-panel activity-panel reveal" style="--order:7"><div class="panel-heading"><div><h2>${t.recentActivity}</h2><p>${t.latestTenDrinks}</p></div><button type="button" id="refresh-stats" class="subtle-button">${icon('refresh')}<span>${t.refreshStats}</span></button></div>${activityTable(stats, lang)}</section>
    <div class="dashboard-footnote"><span id="stats-feedback" role="status">${t.statsAutoRefresh}</span><span class="connection-state"><i></i>${t.connected}</span></div>
  </section>`;
  const notice =
    service && !service.available
      ? `<article class="v2-panel" role="status">${lang === 'ar' ? 'الخدمة غير متاحة. تواصل مع المنصة لتفعيلها. تبقى السجلات والاستردادات متاحة.' : 'Service unavailable. Contact the platform to activate or renew service. History and authorized refunds remain accessible.'}</article>`
      : '';
  const history = ['MASTER_ADMIN', 'MERCHANT'].includes(staff.role)
    ? `<p><a href="/staff/purchases?lang=${lang}">${lang === 'ar' ? 'المشتريات والاستردادات' : 'Purchases and refunds'}</a> · <a href="/staff/customers?lang=${lang}">${lang === 'ar' ? 'عضويات العملاء' : 'Customer memberships'}</a> · <a href="/staff/billing?lang=${lang}">${lang === 'ar' ? 'الاشتراك والفوترة' : 'Subscription & billing'}</a></p>`
    : '';
  return workspacePage(staff, lang, 'stats', notice + history + content);
}
