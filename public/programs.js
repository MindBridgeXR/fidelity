(() => {
  const root = document.querySelector('[data-program-config]');
  if (!root) return;
  const config = JSON.parse(root.dataset.programConfig),
    ar = config.lang === 'ar',
    feedback = document.getElementById('program-feedback'),
    review = document.getElementById('program-review');
  const text = (en, arabic) => (ar ? arabic : en);
  let dirty = false;
  const draft = root.querySelector('[data-program-action=draft]');
  const editor = root.querySelector('[data-tier-editor]');
  function addTier(tier = { name: '', minPoints: '', discountPct: '', color: '#284638' }) {
    if (editor.children.length >= 8) return;
    const row = document.createElement('article');
    row.className = 'v2-panel';
    row.dataset.tierRow = '';
    for (const [key, label, type] of [
      ['name', text('Tier name', 'اسم المستوى'), 'text'],
      [
        'minPoints',
        text('Minimum qualifying purchases', 'الحد الأدنى للمشتريات المؤهلة'),
        'number',
      ],
      ['discountPct', text('Discount %', 'الخصم ٪'), 'number'],
      ['color', text('Display color', 'لون العرض'), 'color'],
    ]) {
      const labelElement = document.createElement('label');
      labelElement.textContent = label;
      const input = document.createElement('input');
      input.dataset.field = key;
      input.type = type;
      input.value = String(tier[key]);
      input.required = true;
      if (type === 'number') {
        input.min = '0';
        input.max = key === 'discountPct' ? '99' : '1000000';
        input.step = '1';
      }
      if (key === 'name') input.maxLength = 60;
      if (!editor.children.length && ['minPoints', 'discountPct'].includes(key)) {
        input.readOnly = true;
        input.value = key === 'minPoints' ? '0' : '15';
      }
      labelElement.append(input);
      row.append(labelElement);
    }
    if (editor.children.length) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'secondary-button';
      remove.textContent = text('Remove tier', 'حذف المستوى');
      remove.onclick = () => {
        row.remove();
        dirty = true;
      };
      row.append(remove);
    }
    editor.append(row);
  }
  if (editor) {
    JSON.parse(editor.dataset.tiers).forEach(addTier);
    root.querySelector('[data-add-tier]').onclick = () => {
      addTier();
      dirty = true;
    };
    draft.addEventListener('input', () => {
      dirty = true;
      review.hidden = true;
    });
  }
  async function request(path, payload) {
    const response = await fetch(window.fidelityUrl(`${path}?lang=${config.lang}`), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-csrf-token': config.csrfToken },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || text('Request failed', 'تعذر الطلب'));
    return data;
  }
  function reviewPreview(data, path, payload, form) {
    review.replaceChildren();
    review.hidden = false;
    const heading = document.createElement('h2');
    heading.textContent = config.review;
    review.append(heading);
    const rules = data.rules ?? data.affected[0]?.nextRules;
    for (const [label, items] of [
      [text('Previously published rules', 'القواعد المنشورة سابقاً'), data.previousRules],
      [text('Proposed rules', 'القواعد المقترحة'), rules],
    ])
      if (items) {
        const title = document.createElement('h3');
        title.textContent = label;
        review.append(title);
        for (const tier of items) {
          const p = document.createElement('p');
          p.textContent = `${tier.name} · ${tier.minPoints} ${text('qualifying purchases', 'مشتريات مؤهلة')} · ${tier.discountPct}%`;
          review.append(p);
        }
      }
    const count = document.createElement('p');
    count.textContent = `${text('Affected merchants', 'التجار المتأثرون')}: ${data.affected.length}`;
    review.append(count);
    for (const merchant of data.affected) {
      const section = document.createElement('article');
      section.className = 'v2-panel';
      const title = document.createElement('h3');
      title.textContent = `${merchant.name} · ${merchant.memberships} ${text('memberships', 'عضويات')}`;
      section.append(title);
      for (const tier of merchant.currentRules) {
        const p = document.createElement('p');
        p.textContent = `${text('Current', 'الحالي')}: ${tier.name} · ${tier.minPoints} · ${tier.discountPct}%`;
        section.append(p);
      }
      for (const change of merchant.transitions) {
        const p = document.createElement('p');
        p.textContent = `${change.from} (${change.discountBefore}%) → ${change.to} (${change.discountAfter}%): ${change.memberships}`;
        section.append(p);
      }
      review.append(section);
    }
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'primary-button';
    confirm.textContent = config.confirm;
    review.append(confirm);
    confirm.onclick = async () => {
      confirm.disabled = true;
      try {
        await request(path, { ...payload, previewToken: data.previewToken });
        location.reload();
      } catch (error) {
        feedback.textContent = error.message;
        confirm.disabled = false;
      }
    };
    review.scrollIntoView({ behavior: 'smooth', block: 'start' });
    form.dataset.previewed = 'true';
  }
  root.querySelectorAll('[data-program-action]').forEach((form) => {
    form.addEventListener('input', () => {
      review.hidden = true;
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (form.dataset.busy || !form.reportValidity()) return;
      const action = form.dataset.programAction;
      if (action === 'publish' && dirty) {
        feedback.textContent = config.saveFirst;
        return;
      }
      const data = Object.fromEntries(new FormData(form));
      for (const key of ['expectedDraftRevision', 'expectedPublishedRevision'])
        if (key in data) data[key] = Number(data[key]);
      if (action === 'draft')
        data.tiers = [...editor.querySelectorAll('[data-tier-row]')].map((row) =>
          Object.fromEntries(
            [...row.querySelectorAll('[data-field]')].map((input) => [
              input.dataset.field,
              ['minPoints', 'discountPct'].includes(input.dataset.field)
                ? Number(input.value)
                : input.value,
            ]),
          ),
        );
      if (action === 'assign' && form.elements.merchantIds)
        data.merchantIds = new FormData(form).getAll('merchantIds');
      form.dataset.busy = 'true';
      const buttons = [...form.querySelectorAll('button')];
      buttons.forEach((b) => (b.disabled = true));
      feedback.textContent = '';
      try {
        const path = form.getAttribute('action');
        if (['publish', 'assign'].includes(action)) {
          const preview = await request(`${path}/preview`, data);
          reviewPreview(preview, path, data, form);
        } else {
          const result = await request(path, data);
          if (result.redirect) location.assign(result.redirect);
          else location.reload();
        }
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        delete form.dataset.busy;
        buttons.forEach((b) => (b.disabled = false));
      }
    });
  });
})();
