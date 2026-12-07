window.fidelityUrl = (path) => {
  const id = document.querySelector('[data-merchant-scope]')?.dataset.merchantScope;
  return id ? path.replace(/^\/api\/staff\//, `/api/platform/merchants/${id}/`) : path;
};
(() => {
  const passwordToggle = document.getElementById('toggle-password');
  passwordToggle?.addEventListener('click', () => {
    const input = document.getElementById('password');
    const showing = input.type === 'password';
    input.type = showing ? 'text' : 'password';
    passwordToggle.setAttribute(
      'aria-label',
      showing ? passwordToggle.dataset.hide : passwordToggle.dataset.show,
    );
    passwordToggle.setAttribute('aria-pressed', String(showing));
  });

  const dashboard = document.getElementById('admin-dashboard');
  if (!dashboard) return;
  const { lang, timeZone, messages: t } = JSON.parse(dashboard.dataset.config);
  const number = new Intl.NumberFormat(lang);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const frames = new WeakMap();

  function animateCount(element, target) {
    if (!element) return;
    cancelAnimationFrame(frames.get(element) || 0);
    const from = Number(element.dataset.displayedCount || 0);
    element.dataset.count = String(target);
    if (reducedMotion.matches || from === target) {
      element.textContent = number.format(target);
      element.dataset.displayedCount = String(target);
      return;
    }
    const start = performance.now();
    const frame = (now) => {
      const progress = Math.min(1, (now - start) / 600);
      const current = Math.round(from + (target - from) * (1 - (1 - progress) ** 3));
      element.textContent = number.format(current);
      element.dataset.displayedCount = String(current);
      if (progress < 1) frames.set(element, requestAnimationFrame(frame));
    };
    frames.set(element, requestAnimationFrame(frame));
  }
  dashboard
    .querySelectorAll('[data-count]')
    .forEach((element) => animateCount(element, Number(element.dataset.count)));

  function renderRecent(events, zone) {
    const tbody = document.getElementById('recent-activity');
    if (!events.length && tbody.querySelector('.table-empty')) return;
    const format = new Intl.DateTimeFormat(lang, {
      timeZone: zone,
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    const rows = events.map((event) => {
      const tr = document.createElement('tr');
      const name = document.createElement('td');
      const person = document.createElement('span');
      person.className = 'activity-person';
      const avatar = document.createElement('span');
      avatar.className = 'activity-avatar';
      avatar.textContent = Array.from(event.customerName)[0] || '?';
      const strong = document.createElement('strong');
      strong.dir = 'auto';
      strong.textContent = event.customerName;
      person.append(avatar, strong);
      name.append(person);
      const staff = document.createElement('td');
      staff.dataset.label = t.staffColumn;
      staff.textContent = event.staffName;
      const date = document.createElement('td');
      date.dataset.label = t.timeColumn;
      const time = document.createElement('time');
      time.dateTime = event.createdAt;
      time.textContent = format.format(new Date(event.createdAt));
      date.append(time);
      const status = document.createElement('td');
      const chip = document.createElement('span');
      chip.className = 'status-chip';
      chip.textContent = t.confirmedStatus;
      status.append(chip);
      tr.append(name, staff, date, status);
      return tr;
    });
    if (!rows.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 4;
      const empty = document.createElement('div');
      empty.className = 'table-empty';
      empty.textContent = t.noActivity;
      cell.append(empty);
      row.append(cell);
      rows.push(row);
    }
    tbody.replaceChildren(...rows);
  }

  function renderStats(data) {
    animateCount(document.getElementById('drinks-today'), data.today);
    animateCount(document.getElementById('total-customers'), data.customers);
    animateCount(document.getElementById('total-drinks'), data.totalDrinks);
    const zone = data.timeZone || timeZone;
    document.getElementById('last-drink').textContent = data.lastDrinkAt
      ? new Intl.DateTimeFormat(lang, {
          timeZone: zone,
          dateStyle: 'medium',
          timeStyle: 'medium',
        }).format(new Date(data.lastDrinkAt))
      : t.noDrinksYet;
    const max = Math.max(1, ...data.weekly.map((day) => day.drinks));
    const weekday = new Intl.DateTimeFormat(lang, { timeZone: 'UTC', weekday: 'short' });
    dashboard.querySelectorAll('.chart-column').forEach((column, index) => {
      const day = data.weekly[index];
      if (!day) return;
      column.querySelector('.bar-count').textContent = number.format(day.drinks);
      const bar = column.querySelector('.chart-bar');
      bar.style.setProperty('--bar-height', `${(day.drinks / max) * 100}%`);
      bar.classList.toggle('empty', day.drinks === 0);
      column.querySelector('.bar-label').textContent = weekday.format(
        new Date(`${day.day}T12:00:00Z`),
      );
    });
    document.getElementById('weekly-total').textContent = number.format(
      data.weekly.reduce((sum, day) => sum + day.drinks, 0),
    );
    renderRecent(data.recent, zone);
  }

  const refreshButton = document.getElementById('refresh-stats');
  const feedback = document.getElementById('stats-feedback');
  const connection = dashboard.querySelector('.connection-state');
  let refreshing = false;
  function connectionState(connected) {
    connection.classList.toggle('offline', !connected);
    connection.lastChild.textContent = connected ? t.connected : t.offlineShort;
  }
  async function refresh() {
    if (refreshing || document.hidden) return;
    if (!navigator.onLine) {
      connectionState(false);
      feedback.textContent = t.offlineMessage;
      return;
    }
    refreshing = true;
    refreshButton.disabled = true;
    refreshButton.classList.add('loading');
    refreshButton.querySelector('span').textContent = t.refreshingStats;
    try {
      const response = await fetch(`/api/staff/stats?lang=${lang}`, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 401) {
        location.assign(`/staff/login?lang=${lang}`);
        return;
      }
      if (!response.ok) throw new Error('stats-unavailable');
      const data = await response.json();
      renderStats(data);
      const updated = new Intl.DateTimeFormat(lang, {
        timeZone: data.timeZone,
        timeStyle: 'short',
      }).format(new Date(data.refreshedAt));
      feedback.textContent = t.updatedAt.replace('{time}', updated);
      connectionState(true);
    } catch {
      feedback.textContent = t.statsRefreshFailed;
      connectionState(false);
    } finally {
      refreshing = false;
      refreshButton.disabled = false;
      refreshButton.classList.remove('loading');
      refreshButton.querySelector('span').textContent = t.refreshStats;
    }
  }
  refreshButton.addEventListener('click', refresh);
  setInterval(refresh, 30000);
  window.addEventListener('online', refresh);
  window.addEventListener('offline', () => {
    connectionState(false);
    feedback.textContent = t.offlineMessage;
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
})();
