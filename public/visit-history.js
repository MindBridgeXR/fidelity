(() => {
  const root = document.querySelector('[data-visit-history]');
  if (!root) return;
  const config = JSON.parse(root.dataset.visitHistory),
    key = `fidelity-visit-void:${config.staffId}:${config.merchantId}`;
  let pending = null,
    busy = false;
  try {
    pending = JSON.parse(sessionStorage.getItem(key) || 'null');
  } catch {
    /* Keep in memory. */
  }
  const feedback = root.querySelector('[data-void-feedback]'),
    retry = root.querySelector('[data-retry-void]');
  function save() {
    try {
      if (pending) sessionStorage.setItem(key, JSON.stringify(pending));
      else sessionStorage.removeItem(key);
    } catch {
      /* Keep in memory. */
    }
  }
  function controls() {
    retry.hidden = !pending;
    retry.disabled = busy;
    root
      .querySelectorAll('form input,form button')
      .forEach((input) => (input.disabled = busy || Boolean(pending)));
  }
  async function commit() {
    if (!pending || busy) return;
    busy = true;
    controls();
    try {
      const response = await fetch(
        window.fidelityUrl(
          `/api/staff/loyalty-confirmations/${pending.id}/void?lang=${config.lang}`,
        ),
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'x-csrf-token': config.csrfToken },
          body: JSON.stringify({ idempotencyKey: pending.key, reason: pending.reason }),
          signal: AbortSignal.timeout(20000),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        if (response.status < 500 && ![401, 429].includes(response.status)) {
          pending = null;
          save();
        }
        throw new Error(result.message || config.failed);
      }
      pending = null;
      save();
      location.reload();
    } catch (error) {
      feedback.textContent = pending ? config.uncertain : error.message;
    } finally {
      busy = false;
      controls();
    }
  }
  root.querySelectorAll('[data-void-confirmation]').forEach((form) =>
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (busy || pending || !form.reportValidity()) return;
      pending = {
        id: form.dataset.voidConfirmation,
        key: crypto.randomUUID(),
        reason: form.elements.reason.value,
      };
      save();
      void commit();
    }),
  );
  retry.addEventListener('click', () => void commit());
  if (pending) feedback.textContent = config.uncertain;
  controls();
})();
