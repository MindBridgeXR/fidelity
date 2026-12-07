(() => {
  const root = document.getElementById('loyalty-settings');
  if (!root) return;
  const config = JSON.parse(root.dataset.config);
  const t = config.messages;
  const el = (id) => document.getElementById(id);
  let tiers = structuredClone(config.tiers);
  let reviewing = false;
  let saving = false;
  function feedback(text) {
    el('tier-feedback').textContent = text;
  }
  function setReview(value) {
    reviewing = value;
    el('tier-editor').hidden = value;
    el('tier-review').hidden = !value;
    el('tier-edit').hidden = !value;
    el('tier-submit').textContent = value ? config.labels.publish : config.labels.review;
  }
  function render() {
    el('tier-rows').replaceChildren(
      ...tiers.map((tier, index) => {
        const row = document.createElement('article');
        row.className = 'designer-level';
        const fields = document.createElement('div');
        fields.className = 'level-fields';
        for (const [key, label, type] of [
          ['name', t.designerLevelName, 'text'],
          ['minPoints', t.designerUnlockAt, 'number'],
          ['discountPct', t.designerDiscount, 'number'],
          ['color', t.designerLevelColor, 'color'],
        ]) {
          const wrapper = document.createElement('label');
          wrapper.className = 'designer-field';
          wrapper.textContent = label;
          const input = document.createElement('input');
          input.type = type;
          input.required = true;
          input.value = tier[key];
          input.dataset.field = key;
          if (type === 'number') {
            input.min = '0';
            input.max = key === 'minPoints' ? '1000000' : '99';
            input.step = '1';
          }
          if (key === 'name') input.maxLength = 60;
          if (index === 0 && (key === 'minPoints' || key === 'discountPct')) input.readOnly = true;
          input.addEventListener('input', () => {
            tier[key] = type === 'number' ? Number(input.value) : input.value;
          });
          wrapper.append(input);
          fields.append(wrapper);
        }
        row.append(fields);
        if (index > 0) {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.textContent = t.designerRemoveLevel;
          remove.addEventListener('click', () => {
            tiers.splice(index, 1);
            render();
          });
          row.append(remove);
        }
        return row;
      }),
    );
    el('tier-add').disabled = tiers.length >= 8;
  }
  async function api(path, body) {
    const response = await fetch(
      window.fidelityUrl(`/api/staff/tiers${path}?lang=${config.lang}`),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': config.csrfToken },
        body: JSON.stringify(body),
      },
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || t.unavailable);
    return result;
  }
  el('tier-add').addEventListener('click', () => {
    tiers.push({
      name: '',
      minPoints: tiers.at(-1).minPoints + 1,
      discountPct: tiers.at(-1).discountPct,
      color: tiers.at(-1).color,
    });
    render();
  });
  el('tier-edit').addEventListener('click', () => {
    if (!saving) setReview(false);
  });
  el('tier-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    saving = true;
    el('tier-submit').disabled = true;
    el('tier-edit').disabled = true;
    feedback('');
    try {
      const body = { revision: config.revision, tiers };
      if (!reviewing) {
        await api('/preview', body);
        el('tier-summary').replaceChildren(
          ...tiers.map((tier, index) => {
            const item = document.createElement('p');
            item.textContent = `${tier.name} · ${t.designerUnlockAt}: ${tier.minPoints} · ${t.discount}: ${tier.discountPct}%${index === tiers.length - 1 ? ` · ${config.labels.top}` : ''}`;
            item.style.borderInlineStart = `6px solid ${tier.color}`;
            item.style.paddingInlineStart = '12px';
            return item;
          }),
        );
        setReview(true);
      } else {
        const result = await api('', body);
        config.revision = result.settings.revision;
        tiers = structuredClone(result.settings.tiers);
        render();
        setReview(false);
        feedback(config.labels.saved);
      }
    } catch (error) {
      feedback(error.message);
    } finally {
      saving = false;
      el('tier-submit').disabled = false;
      el('tier-edit').disabled = false;
    }
  });
  render();
})();
