(() => {
  const root = document.querySelector('[data-billing-config]');
  if (!root) return;
  const config = JSON.parse(root.dataset.billingConfig);
  const submitLabel = (form) => form.querySelector('button[type=submit]').textContent;
  for (const form of root.querySelectorAll('[data-billing-form]')) {
    const path = form.getAttribute('action');
    const originalLabel = submitLabel(form);
    const key = `fidelity-billing:${config.staffId}:${path}:${form.elements.id?.value || 'new'}`;
    const result = form.querySelector('.billing-result'),
      submit = form.querySelector('button[type=submit]'),
      confirm = form.querySelector('.billing-confirm');
    let preview = null,
      pending = null,
      busy = false;
    try {
      pending = JSON.parse(sessionStorage.getItem(key) || 'null');
    } catch {
      /* In-memory retry remains available. */
    }
    function controls() {
      form
        .querySelectorAll('input,select')
        .forEach((input) => (input.disabled = busy || Boolean(pending)));
      submit.disabled = busy || Boolean(pending);
      submit.textContent = pending ? config.retry : originalLabel;
      if (confirm) {
        confirm.hidden = !preview && !pending;
        confirm.disabled = busy;
        confirm.textContent = pending ? config.retry : config.confirm;
      }
      if (pending) {
        result.textContent = config.uncertain;
        submit.disabled = busy;
        submit.textContent = config.retry;
      }
    }
    function save() {
      try {
        if (pending) sessionStorage.setItem(key, JSON.stringify(pending));
        else sessionStorage.removeItem(key);
      } catch {
        /* Preserve the same request in memory. */
      }
    }
    async function request(url, payload) {
      const response = await fetch(window.fidelityUrl(`${url}?lang=${config.lang}`), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-csrf-token': config.csrfToken },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000),
      });
      const data = await response.json();
      if (!response.ok)
        throw Object.assign(new Error(data.message || 'Unable to save'), {
          status: response.status,
        });
      return data;
    }
    function payload() {
      const data = Object.fromEntries(new FormData(form));
      for (const name of ['revision', 'expectedRevision', 'graceDays'])
        if (name in data) {
          if (data[name] === '') delete data[name];
          else data[name] = Number(data[name]);
        }
      if ('applyRollout' in data) data.applyRollout = form.elements.applyRollout.checked;
      for (const name of ['monthly', 'annual']) if (name in data && !data[name]) data[name] = null;
      if (!data.agreedPrice) delete data.agreedPrice;
      for (const name of ['receivedAt', 'coverageStart', 'expiresAt'])
        if (data[name])
          data[name] = new Date(
            data[name].includes('T') ? `${data[name]}Z` : `${data[name]}T00:00:00.000Z`,
          ).toISOString();
      if (!path.endsWith('/assign') && !path.endsWith('/cancel'))
        data.idempotencyKey = crypto.randomUUID();
      if (path.endsWith('/correct')) {
        const { reason, ...replacement } = data;
        return { reversal: { reason, idempotencyKey: crypto.randomUUID() }, replacement };
      }
      return data;
    }
    async function commit() {
      if (!pending || busy) return;
      busy = true;
      controls();
      try {
        await request(path, pending);
        pending = null;
        save();
        result.textContent = config.saved;
        location.reload();
      } catch (error) {
        result.textContent = error.status ? error.message : config.uncertain;
        if ([400, 404, 409].includes(error.status)) {
          pending = null;
          preview = null;
          save();
        }
      } finally {
        busy = false;
        controls();
      }
    }
    form.addEventListener('input', () => {
      if (!pending) {
        preview = null;
        result.textContent = '';
        controls();
      }
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy) return;
      if (pending) {
        await commit();
        return;
      }
      if (!form.reportValidity()) return;
      const data = payload();
      if (!form.dataset.preview) {
        pending = data;
        save();
        await commit();
        return;
      }
      busy = true;
      controls();
      try {
        const proposed = await request(form.dataset.preview, data.replacement || data);
        preview = data;
        result.textContent = `${new Intl.DateTimeFormat(config.lang, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' }).format(new Date(proposed.coverageStart))} → ${new Intl.DateTimeFormat(config.lang, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' }).format(new Date(proposed.coverageEnd))} UTC · ${config.lang === 'ar' ? 'نهاية المهلة' : 'Grace deadline'}: ${new Intl.DateTimeFormat(config.lang, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' }).format(new Date(proposed.graceDeadline))}`;
      } catch (error) {
        result.textContent = error.message || config.uncertain;
        preview = null;
      } finally {
        busy = false;
        controls();
      }
    });
    confirm?.addEventListener('click', async () => {
      if (busy) return;
      if (!pending && preview) {
        pending = preview;
        save();
      }
      await commit();
    });
    controls();
  }
})();
