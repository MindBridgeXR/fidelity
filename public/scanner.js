(() => {
  const root = document.getElementById('staff-scanner');
  if (!root) return;
  const { lang, csrfToken, staffId, merchantId, messages: t } = JSON.parse(root.dataset.config),
    el = (id) => document.getElementById(id),
    n = new Intl.NumberFormat(lang),
    key = `fidelity-loyalty-confirmation:${staffId}:${merchantId}`;
  let selected = null,
    pending = null,
    busy = false,
    camera = null,
    starting = false,
    decoding = false,
    cooldownUntil = 0,
    resetTimer = null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (
      saved &&
      /^[A-Za-z0-9_-]{43}$/.test(saved.scanSession) &&
      /^[a-f0-9-]{36}$/i.test(saved.idempotencyKey)
    )
      pending = saved;
  } catch {
    /* In-memory retries remain possible. */
  }
  const status = (message, error = false) => {
    el('scanner-status').textContent = message;
    el('scanner-status').className = error ? 'form-error' : '';
  };
  function save() {
    try {
      if (pending) sessionStorage.setItem(key, JSON.stringify(pending));
      else sessionStorage.removeItem(key);
    } catch {
      /* Keep the same key in memory. */
    }
  }
  function controls() {
    const remaining = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
    root.dataset.state = busy
      ? pending
        ? 'confirming'
        : 'looking-up'
      : pending
        ? 'uncertain'
        : selected
          ? 'ready-to-confirm'
          : 'ready-to-scan';
    el('offline-banner').hidden = navigator.onLine;
    el('customer-panel').hidden = !selected && !pending;
    el('capture-panel').hidden = Boolean(selected || pending);
    el('confirm-discount').disabled =
      busy ||
      !navigator.onLine ||
      (!pending &&
        (!(selected?.confirmationAllowed ?? selected?.verified) ||
          !selected?.scanSession ||
          remaining > 0));
    el('confirm-discount').textContent =
      busy && pending ? t.confirming : pending ? t.retry : t.confirm;
    el('next-customer').disabled = busy || Boolean(pending);
    el('lookup-button').disabled = busy || Boolean(pending) || !navigator.onLine;
    el('token').disabled = busy || Boolean(pending);
    el('start-camera').disabled = busy || starting || Boolean(pending) || !navigator.onLine;
    el('stop-camera').hidden = !camera?.isScanning;
    el('start-camera').hidden = Boolean(camera?.isScanning);
    el('cooldown').textContent = remaining
      ? t.cooldown.replace('{seconds}', n.format(remaining))
      : '';
  }
  async function api(path, payload) {
    const response = await fetch(window.fidelityUrl(`/api/staff/${path}?lang=${lang}`), {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 401) el('relogin').hidden = false;
      throw Object.assign(new Error(result.message || t.failed), {
        status: response.status,
        result,
      });
    }
    return result;
  }
  function parseToken(value) {
    const token = value.trim();
    if (/^[A-Za-z0-9_-]{22}$/.test(token)) return token;
    try {
      const url = new URL(token);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      return url.pathname.match(/^\/card\/([A-Za-z0-9_-]{22})\/?$/)?.[1] ?? null;
    } catch {
      return null;
    }
  }
  async function stopCamera() {
    if (camera?.isScanning) {
      try {
        await camera.stop();
      } catch {
        /* Track may have ended. */
      }
    }
    el('camera-hint').hidden = false;
    controls();
  }
  function display(view) {
    selected = view;
    cooldownUntil = Date.now() + (view.cooldownRemainingSeconds ?? 0) * 1000;
    el('customer-name').textContent = view.customerName;
    el('verification-status').hidden = false;
    el('verification-status').textContent = view.verified ? t.verified : t.unverified;
    el('verification-status').className = view.verified ? 'status-chip' : 'form-error';
    el('purchase-discount').textContent = t.apply.replace('{discount}', n.format(view.discountPct));
    el('customer-rank').textContent = view.tier;
    el('customer-points').textContent = n.format(view.qualifyingPurchases);
    el('next-tier').textContent = view.topTier
      ? t.top
      : t.remaining
          .replace('{count}', n.format(view.remainingPurchases))
          .replace('{tier}', view.nextTier ?? '');
    controls();
  }
  function ready(keepResult = false) {
    clearTimeout(resetTimer);
    selected = null;
    decoding = false;
    cooldownUntil = 0;
    el('token').value = '';
    if (!keepResult) el('confirmation-result').hidden = true;
    status('');
    controls();
    el('start-camera').focus();
  }
  async function lookup(value) {
    if (busy || pending || decoding) return;
    const token = parseToken(value);
    if (!token) {
      status(t.invalid, true);
      return;
    }
    decoding = true;
    busy = true;
    clearTimeout(resetTimer);
    el('confirmation-result').hidden = true;
    selected = null;
    controls();
    status(t.lookupBusy);
    try {
      if (camera?.isScanning) {
        try {
          camera.pause(true);
        } catch {
          /* Stop below. */
        }
      }
      await stopCamera();
      const view = await api('scan-session', { token });
      display(view);
      status(view.verified ? '' : t.mobile, !view.verified);
    } catch (error) {
      selected = null;
      status(error.status ? error.message : t.failed, true);
    } finally {
      busy = false;
      decoding = false;
      controls();
    }
  }
  el('lookup-form').addEventListener('submit', (event) => {
    event.preventDefault();
    lookup(el('token').value);
  });
  el('start-camera').addEventListener('click', async () => {
    if (busy || pending || starting || selected) return;
    if (!window.isSecureContext || typeof Html5Qrcode === 'undefined') {
      status(t.cameraDenied, true);
      return;
    }
    starting = true;
    clearTimeout(resetTimer);
    el('confirmation-result').hidden = true;
    controls();
    try {
      camera ??= new Html5Qrcode('qr-reader', {
        formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
        verbose: false,
      });
      const options = {
          fps: 10,
          qrbox: (w, h) => {
            const side = Math.floor(Math.min(w, h) * 0.7);
            return { width: side, height: side };
          },
        },
        decoded = (value) => {
          if (!busy && !selected && !pending && !decoding) void lookup(value);
        };
      await camera.start({ facingMode: 'environment' }, options, decoded, () => {});
      el('camera-hint').hidden = true;
      status('');
    } catch {
      status(t.cameraDenied, true);
    } finally {
      starting = false;
      controls();
    }
  });
  el('stop-camera').addEventListener('click', () => void stopCamera());
  el('confirm-discount').addEventListener('click', async () => {
    if (el('confirm-discount').disabled || busy) return;
    pending ??= { scanSession: selected.scanSession, idempotencyKey: crypto.randomUUID() };
    save();
    busy = true;
    controls();
    status('');
    try {
      const result = await api('loyalty-confirmations', pending);
      pending = null;
      save();
      selected = null;
      el('confirmation-result').hidden = false;
      el('applied-discount').textContent = t.applied.replace(
        '{discount}',
        n.format(result.appliedDiscountPct),
      );
      el('next-discount').textContent = t.next.replace(
        '{discount}',
        n.format(result.currentDiscountPct),
      );
      el('confirmed-progress').textContent =
        `${result.currentTier} · ${t.progress}: ${n.format(result.qualifyingPurchases)}`;
      el('rank-up').textContent = result.unlockedTier
        ? t.unlocked.replace('{tier}', result.currentTier)
        : result.topTier
          ? t.top
          : t.remaining
              .replace('{count}', n.format(result.remainingPurchases))
              .replace('{tier}', result.nextTier ?? '');
      root.dataset.state = 'confirmed';
      resetTimer = setTimeout(() => ready(true), 2200);
    } catch (error) {
      if (error.result?.refreshed) {
        pending = null;
        save();
        display(error.result.refreshed);
        status(t.expired, true);
      } else if (error.status && error.status < 500 && ![401, 429].includes(error.status)) {
        pending = null;
        save();
        if (error.result?.error === 'COOLDOWN') {
          cooldownUntil = Date.now() + (error.result.cooldownRemainingSeconds ?? 0) * 1000;
        } else {
          selected = null;
        }
        status(error.message, true);
      } else {
        status(error.status === 401 ? error.message : t.uncertain, true);
      }
    } finally {
      busy = false;
      controls();
    }
  });
  el('next-customer').addEventListener('click', () => {
    if (!busy && !pending) ready();
  });
  window.addEventListener('online', controls);
  window.addEventListener('offline', controls);
  window.addEventListener('pagehide', () => void stopCamera());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void stopCamera();
  });
  document
    .querySelector('form[action^="/staff/logout"]')
    ?.addEventListener('submit', () => void stopCamera());
  setInterval(controls, 1000);
  if (pending) {
    el('verification-status').hidden = true;
    el('customer-name').textContent = t.retry;
    status(t.uncertain, true);
  }
  controls();
  if ('serviceWorker' in navigator)
    navigator.serviceWorker.register('/staff/sw.js').catch(() => {});
})();
