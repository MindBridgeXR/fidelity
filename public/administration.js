(() => {
  const root = document.querySelector('[data-v2-config]');
  if (!root) return;
  const { csrfToken, lang, messages: t } = JSON.parse(root.dataset.v2Config);
  const errors = {
    ALREADY_EXISTS: t.exists,
    LAST_ADMIN: t.lastAdmin,
    INVALID_PRICE: t.invalidPrice,
    MENU_CHANGED: t.stale,
    CURRENCY_LOCKED: t.stale,
    ONBOARDING_INCOMPLETE: t.incomplete,
  };
  async function send(form, path, payload) {
    const result = form.querySelector('.v2-result');
    const buttons = [...form.querySelectorAll('button')];
    if (form.dataset.busy) return;
    form.dataset.busy = 'true';
    buttons.forEach((button) => {
      button.disabled = true;
    });
    result.textContent = '';
    try {
      const response = await fetch(window.fidelityUrl(`${path}?lang=${lang}`), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(errors[data.error] || data.message || t.failed);
      if (data.invitationPath) {
        result.textContent = `${t.invitation} `;
        const link = document.createElement('a');
        link.href = data.invitationPath;
        link.textContent = new URL(data.invitationPath, location.origin).href;
        result.append(link);
      } else if (data.redirect) location.assign(data.redirect);
      else location.reload();
    } catch (error) {
      result.textContent = error.message || t.failed;
    } finally {
      delete form.dataset.busy;
      buttons.forEach((button) => {
        button.disabled = false;
      });
    }
  }
  root.querySelectorAll('[data-v2-form]').forEach((form) => {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const payload = Object.fromEntries(new FormData(form));
      if (form.elements.disabled) payload.disabled = form.elements.disabled.checked;
      send(form, new URL(form.action).pathname, payload);
    });
  });
  const editor = document.getElementById('menu-editor');
  if (!editor) return;
  const state = JSON.parse(editor.dataset.menu);
  const rows = document.getElementById('menu-rows');
  function addRow(item = {}) {
    if (rows.children.length >= 100) return;
    const row = document.createElement('div');
    row.className = 'menu-edit-row';
    if (item.id) row.dataset.id = item.id;
    for (const [key, text, max] of [
      ['name', t.item, 120],
      ['category', t.category, 80],
      ['variant', t.variant, 80],
      ['price', t.price, 12],
    ]) {
      const label = document.createElement('label');
      label.textContent = text;
      const input = document.createElement('input');
      input.dataset.field = key;
      input.value = item[key] || '';
      input.maxLength = max;
      input.required = key !== 'variant';
      if (key === 'price') {
        input.inputMode = 'decimal';
        input.pattern = '[0-9]+(\\.[0-9]{1,3})?';
      }
      label.append(input);
      row.append(label);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary-button';
    remove.textContent = t.remove;
    remove.addEventListener('click', () => row.remove());
    row.append(remove);
    rows.append(row);
  }
  state.items.forEach(addRow);
  if (!state.items.length) addRow();
  document.getElementById('add-menu-item').addEventListener('click', () => addRow());
  editor.addEventListener('submit', (event) => {
    event.preventDefault();
    const items = [...rows.children].map((row) => {
      const item = Object.fromEntries(
        [...row.querySelectorAll('input')].map((i) => [i.dataset.field, i.value.trim()]),
      );
      if (row.dataset.id) item.id = row.dataset.id;
      return item;
    });
    send(editor, '/api/staff/menu', {
      revision: state.revision,
      currency: editor.elements.currency.value,
      items,
    });
  });
})();
