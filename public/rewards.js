(() => {
  const root = document.querySelector('[data-rewards-config]');
  if (!root) return;
  const {
    csrfToken,
    staffId,
    restaurantId,
    lang,
    messages: t,
  } = JSON.parse(root.dataset.rewardsConfig);
  const key = `fidelity-refund:${staffId}:${restaurantId}`;
  const money = (amount, currency) =>
    new Intl.NumberFormat(lang, { style: 'currency', currency }).format(
      amount / (currency === 'TND' ? 1000 : 100),
    );
  async function api(path, payload) {
    const response = await fetch(window.fidelityUrl(`${path}?lang=${lang}`), {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });
    const data = await response.json();
    if (!response.ok)
      throw Object.assign(
        new Error(data.error === 'LOYALTY_MODE_LOCKED' ? t.modeLocked : data.message || t.failed),
        { code: data.error, status: response.status },
      );
    return data;
  }
  if (!document.getElementById('pending-refund')) return;
  let pending = null;
  let busy = false;
  const forms = [...document.querySelectorAll('.refund-form')];
  try {
    pending = JSON.parse(sessionStorage.getItem(key) || 'null');
  } catch {
    /* No stored request. */
  }
  function save() {
    try {
      if (pending) sessionStorage.setItem(key, JSON.stringify(pending));
      else sessionStorage.removeItem(key);
    } catch {
      /* Retain in memory. */
    }
  }
  function controls() {
    document.getElementById('pending-refund').hidden = !pending;
    document.getElementById('retry-refund').disabled = busy;
    forms.forEach((form) => {
      form.querySelectorAll('input, button').forEach((el) => {
        el.disabled = busy || Boolean(pending) || el.getAttribute('max') === '0';
      });
      const confirm = form.querySelector('button[type=submit]');
      if (confirm) confirm.disabled = busy || Boolean(pending) || !form.refundQuote;
    });
  }
  async function confirm() {
    if (!pending || busy) return;
    busy = true;
    controls();
    const result = document.getElementById('pending-refund-result');
    try {
      await api(`/api/staff/purchases/${pending.purchaseId}/refund`, pending.payload);
      pending = null;
      save();
      location.reload();
    } catch (error) {
      result.textContent = error.status ? error.message : t.uncertain;
      if (
        [
          'INVALID_REQUEST',
          'REFUND_CHANGED',
          'REFUND_EXCEEDS_PURCHASE',
          'NOT_FOUND',
          'IDEMPOTENCY_CONFLICT',
        ].includes(error.code)
      ) {
        pending = null;
        save();
        forms.forEach((form) => {
          form.refundQuote = null;
          form.querySelector('.v2-result').textContent = error.message;
        });
      }
    } finally {
      busy = false;
      controls();
    }
  }
  document.getElementById('retry-refund').addEventListener('click', confirm);
  for (const form of forms) {
    const quoteButton = form.querySelector('.quote-refund');
    if (!quoteButton) continue;
    form.addEventListener('input', () => {
      form.refundQuote = null;
      form.querySelector('.refund-quote').textContent = '';
      controls();
    });
    quoteButton.addEventListener('click', async () => {
      if (pending || busy || !form.reportValidity()) return;
      const lines = [...form.querySelectorAll('[data-line]')]
        .map((i) => ({ purchaseLineId: i.dataset.line, quantity: Number(i.value) }))
        .filter((l) => l.quantity > 0);
      if (!lines.length) return;
      busy = true;
      controls();
      try {
        const quote = await api(`/api/staff/purchases/${form.dataset.purchaseId}/refund-quote`, {
          lines,
        });
        form.refundQuote = { lines, ...quote };
        form.querySelector('.refund-quote').textContent =
          `${t.total}: ${money(quote.totalMinor, quote.currency)} · ${t.qualifyingReversed}: ${quote.qualifyingProgressToReverse || 0}` +
          (quote.pointsToReverse || quote.pointsToRestore
            ? ` · ${t.reversed}: ${quote.pointsToReverse} · ${t.restored}: ${quote.pointsToRestore}`
            : '');
      } catch (error) {
        form.querySelector('.v2-result').textContent = error.message;
      } finally {
        busy = false;
        controls();
      }
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (pending || busy || !form.refundQuote) return;
      pending = {
        purchaseId: form.dataset.purchaseId,
        payload: {
          lines: form.refundQuote.lines,
          reason: form.elements.reason.value,
          expectedRefundCount: form.refundQuote.expectedRefundCount,
          idempotencyKey: crypto.randomUUID(),
        },
      };
      save();
      confirm();
    });
  }
  controls();
})();
