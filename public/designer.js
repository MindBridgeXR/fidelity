(() => {
  const root = document.getElementById('card-designer');
  if (!root) return;
  const config = JSON.parse(root.dataset.config);
  const { lang, messages: t, themes, csrfToken } = config;
  const el = (id) => document.getElementById(id);
  const number = new Intl.NumberFormat(lang);
  const firstStep = 0;
  const storageKey = `fidelity-design-membership:${config.restaurantId}:${config.staffId}`;
  const clone = (value) => structuredClone(value);
  let published = clone(config.settings);
  let draft = clone(published);
  let logoUrl = config.logoUrl;
  let step = firstStep;
  let points = 0;
  let uploading = false;
  let saving = false;
  let previewTimer;
  let previewController;
  let previewSequence = 0;
  let lastErrorStatus = 0;
  const previewPanel = el('designer-preview');
  const previewDialog = el('card-preview-dialog');
  const previewButton = el('open-card-preview');
  let previousPreviewOpen = true;
  let previousScroll = 0;

  previewButton.addEventListener('click', () => {
    if (previewDialog.open) return;
    previousPreviewOpen = previewPanel.open;
    previousScroll = window.scrollY;
    previewPanel.open = true;
    el('preview-modal-content').append(previewPanel);
    previewDialog.showModal();
    previewButton.setAttribute('aria-expanded', 'true');
  });
  el('close-card-preview').addEventListener('click', () => previewDialog.close());
  previewDialog.addEventListener('click', (event) => {
    const box = previewDialog.getBoundingClientRect();
    if (
      event.target === previewDialog &&
      (event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom)
    )
      previewDialog.close();
  });
  previewDialog.addEventListener('close', () => {
    el('preview-home-anchor').after(previewPanel);
    previewPanel.open = previousPreviewOpen;
    previewButton.setAttribute('aria-expanded', 'false');
    window.scrollTo({ top: previousScroll, behavior: 'instant' });
    previewButton.focus({ preventScroll: true });
  });

  function message(text, error = false) {
    const box = el('designer-feedback');
    box.textContent = text;
    box.hidden = !text;
    box.classList.toggle('error', error);
  }
  function remember() {
    try {
      if (JSON.stringify(draft) === JSON.stringify(published))
        sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify({ settings: draft, step, points }));
    } catch {
      /* In-memory editing still works. */
    }
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    if (
      saved?.settings?.revision === published.revision &&
      Array.isArray(saved.settings.tiers) &&
      saved.settings.tiers.length >= 1 &&
      saved.settings.tiers.length <= 8 &&
      typeof saved.settings.programName === 'string' &&
      typeof saved.settings.cardTagline === 'string'
    ) {
      draft = saved.settings;
      draft.tiers = clone(published.tiers);
      step = Math.max(firstStep, Math.min(3, Number(saved.step) || 0));
      points = Math.max(0, Math.min(1000000, Number(saved.points) || 0));
      message(t.designerDraftRestored);
    }
  } catch {
    /* Ignore malformed tab storage. */
  }

  async function api(path, body, signal) {
    const isFile = body instanceof FormData;
    const response = await fetch(
      window.fidelityUrl(`/api/staff/card-designer${path}?lang=${lang}`),
      {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
        headers: {
          'x-csrf-token': csrfToken,
          ...(isFile ? {} : { 'content-type': 'application/json' }),
        },
        body: isFile ? body : JSON.stringify(body),
      },
    );
    const result = await response.json();
    if (!response.ok)
      throw Object.assign(new Error(result.message || t.unavailable), { status: response.status });
    return result;
  }

  function validation(through = 3) {
    if (
      !draft.programName.trim() ||
      draft.programName.length > 120 ||
      draft.cardTagline.length > 160
    )
      return { step: 0, text: t.designerBrandInvalid };
    if (through < 1) return null;
    if (!Number.isInteger(draft.stampCount) || draft.stampCount < 1 || draft.stampCount > 24)
      return { step: 1, text: t.designerStampsInvalid };
    if (through < 2) return null;
    if (!draft.tiers.length || draft.tiers.length > 8)
      return { step: 2, text: t.designerLevelsInvalid };
    const names = new Set();
    for (let index = 0; index < draft.tiers.length; index++) {
      const tier = draft.tiers[index];
      const previous = draft.tiers[index - 1];
      const name = tier.name.trim().normalize('NFKC').toLowerCase();
      if (!name || tier.name.length > 60 || names.has(name))
        return { step: 2, text: t.designerNamesInvalid };
      names.add(name);
      if (
        !Number.isInteger(tier.minPoints) ||
        tier.minPoints < 0 ||
        tier.minPoints > 1000000 ||
        (index === 0 ? tier.minPoints !== 0 : tier.minPoints <= previous.minPoints)
      )
        return { step: 2, text: t.designerThresholdsInvalid };
      if (
        !Number.isInteger(tier.discountPct) ||
        tier.discountPct < 0 ||
        tier.discountPct >= 100 ||
        (index === 0 ? tier.discountPct !== 15 : tier.discountPct <= previous.discountPct)
      )
        return { step: 2, text: t.designerDiscountsInvalid };
      if (!/^#[a-f0-9]{6}$/i.test(tier.color)) return { step: 2, text: t.designerColorsInvalid };
    }
    return null;
  }

  function updateControls() {
    const dirty = JSON.stringify(draft) !== JSON.stringify(published);
    el('design-state').textContent = saving
      ? t.designerPublishing
      : dirty
        ? t.designerUnsaved
        : t.designerPublished;
    el('design-state').classList.toggle('dirty', dirty);
    el('previous-step').disabled = step === firstStep || saving || uploading;
    el('next-step').disabled = saving || uploading;
    el('publish-design').disabled = saving || uploading;
    el('logo-file').disabled = uploading || saving;
    el('remove-logo').disabled = uploading || saving;
    el('hero-file').disabled = uploading || saving;
    el('remove-hero').disabled = uploading || saving;
    root.querySelectorAll('[data-step]').forEach((button) => {
      button.disabled = saving || uploading;
    });
  }
  function setStep(next, scroll = false) {
    step = next === 2 ? 3 : Math.max(firstStep, next);
    root.dataset.step = String(step);
    root.querySelectorAll('[data-panel]').forEach((panel) => {
      panel.hidden = Number(panel.dataset.panel) !== step;
    });
    root.querySelectorAll('[data-step]').forEach((button) => {
      const index = Number(button.dataset.step);
      button.hidden = index === 2;
      button.querySelector('span').textContent = number.format(index === 3 ? 3 : index + 1);
      if (index === step) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      button.classList.toggle('complete', index < step);
    });
    el('next-step').hidden = step === 3;
    el('publish-design').hidden = step !== 3;
    el('step-caption').textContent = t.designerStepOf
      .replace('{step}', number.format(step === 3 ? 3 : step + 1))
      .replace('{total}', number.format(3));
    if (step === 3) renderReview();
    updateControls();
    remember();
    if (scroll)
      root.querySelector('.wizard-steps').scrollIntoView({
        block: 'start',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
  }
  function goTo(next) {
    if (saving || uploading) return;
    if (next > step) {
      const error = validation(next - 1);
      if (error) {
        setStep(error.step);
        message(error.text, true);
        return;
      }
      const invalid = root.querySelector(
        `[data-panel="${step}"] input:invalid, [data-panel="${step}"] textarea:invalid`,
      );
      if (invalid) {
        invalid.reportValidity();
        return;
      }
    }
    message('');
    setStep(next, true);
  }

  function previewSelectors() {
    const select = el('preview-level');
    const selected = draft.tiers.reduce(
      (best, tier, index) =>
        Number.isFinite(tier.minPoints) && tier.minPoints <= points ? index : best,
      0,
    );
    select.replaceChildren(
      ...draft.tiers.map((tier, index) => {
        const option = document.createElement('option');
        option.value = String(index);
        option.textContent =
          tier.name || t.designerDefaultLevel.replace('{number}', number.format(index + 1));
        return option;
      }),
    );
    select.value = String(selected);
    const finalThreshold = draft.tiers.at(-1)?.minPoints || 0;
    const lastGap = Math.max(1, finalThreshold - (draft.tiers.at(-2)?.minPoints || 0));
    const max = Math.min(1000000, Math.max(points, finalThreshold + lastGap));
    el('preview-slider').max = String(max);
    el('preview-slider').value = String(points);
    el('preview-points').value = String(points);
  }
  function renderFields() {
    el('program-name').value = draft.programName;
    el('card-tagline').value = draft.cardTagline;
    el('card-background').value = draft.cardBackgroundColor || '#F5F2EA';
    el('card-accent').value = draft.cardAccentColor || '#284638';
    root.querySelectorAll('input[name="cardTheme"]').forEach((input) => {
      input.checked = input.value === draft.cardTheme;
    });
    root.querySelectorAll('input[name="stampIcon"]').forEach((input) => {
      input.checked = input.value === draft.stampIcon;
    });
    previewSelectors();
    updateControls();
  }
  function renderReview() {
    const theme = themes.find((entry) => entry.id === draft.cardTheme);
    const items = [
      [t.designerProgramName, draft.programName],
      [t.designerThemeStep, theme ? t[theme.nameKey] : ''],
      [t.designerLevelCount, number.format(draft.tiers.length)],
    ];
    el('design-summary').replaceChildren(
      ...items.map(([label, value]) => {
        const row = document.createElement('div');
        const term = document.createElement('dt');
        term.textContent = label;
        const detail = document.createElement('dd');
        detail.textContent = value;
        row.append(term, detail);
        return row;
      }),
    );
    el('review-levels').replaceChildren(
      ...draft.tiers.map((tier) => {
        const row = document.createElement('div');
        row.className = 'review-level-row';
        const swatch = document.createElement('i');
        swatch.style.backgroundColor = tier.color;
        const name = document.createElement('strong');
        name.textContent = tier.name;
        const detail = document.createElement('span');
        detail.textContent = `${number.format(tier.minPoints)} ${t.drinks} · ${number.format(tier.discountPct)}%`;
        row.append(swatch, name, detail);
        return row;
      }),
    );
    el('affected-cards').textContent = t.designerAffected.replace(
      '{count}',
      number.format(config.cardCount),
    );
  }

  function applyPreview(result) {
    const card = el('preview-card');
    card.style.setProperty('--member-bg', result.background);
    card.style.setProperty('--member-ink', result.foreground);
    card.style.setProperty('--member-accent', result.accent);
    card.style.setProperty('--tier-color', result.tier.color);
    card.style.setProperty('--tier-ink', result.tierForeground);
    card.dataset.theme = result.theme;
    el('preview-name').textContent = result.programName;
    el('preview-tagline').textContent = result.cardTagline;
    el('preview-tagline').hidden = !result.cardTagline;
    el('preview-logo').hidden = !result.logoUrl;
    el('preview-monogram').hidden = Boolean(result.logoUrl);
    el('preview-monogram').textContent = Array.from(result.programName)[0] || 'M';
    el('preview-logo').src = result.logoUrl || '/assets/wallet-logo.png';
    el('uploaded-logo').src = result.logoUrl || '/assets/wallet-logo.png';
    el('preview-strip').src = result.stripUrl;
    el('preview-strip').alt = '';
    el('preview-rank').textContent = result.rank;
    el('preview-discount').textContent = `${number.format(result.discountPct)}%`;
    el('preview-stamps').textContent = result.progressText;
    el('preview-total').textContent = result.qualifyingText;
    el('preview-meter').setAttribute('aria-valuenow', String(result.progressPercent));
    el('preview-meter').setAttribute('aria-valuetext', result.progressText);
    el('preview-meter-fill').style.width = `${result.progressPercent}%`;
  }
  async function updatePreview() {
    if (validation()) {
      el('preview-feedback').textContent = t.designerPreviewInvalid;
      return;
    }
    const sequence = ++previewSequence;
    previewController?.abort();
    const controller = new AbortController();
    previewController = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    el('designer-preview').classList.add('loading');
    el('preview-feedback').textContent = t.designerUpdatingPreview;
    try {
      const result = await api('/preview', { settings: draft, points }, controller.signal);
      if (sequence !== previewSequence) return;
      applyPreview(result);
      el('preview-feedback').textContent = t.designerPreviewOnly;
    } catch (error) {
      if (sequence === previewSequence)
        el('preview-feedback').textContent =
          error.status === 401 ? t.loginRequired : t.designerPreviewFailed;
    } finally {
      clearTimeout(timeout);
      if (sequence === previewSequence) el('designer-preview').classList.remove('loading');
    }
  }
  function changed() {
    previewSequence++;
    previewController?.abort();
    el('preview-name').textContent = draft.programName;
    el('preview-tagline').textContent = draft.cardTagline;
    el('preview-tagline').hidden = !draft.cardTagline;
    previewSelectors();
    updateControls();
    remember();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(updatePreview, 250);
  }

  el('program-name').addEventListener('input', (event) => {
    draft.programName = event.target.value;
    changed();
  });
  el('card-tagline').addEventListener('input', (event) => {
    draft.cardTagline = event.target.value;
    changed();
  });
  for (const [id, key] of [
    ['card-background', 'cardBackgroundColor'],
    ['card-accent', 'cardAccentColor'],
  ])
    el(id).addEventListener('input', (event) => {
      draft[key] = event.target.value;
      changed();
    });
  el('hero-file').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file || uploading || saving) return;
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      file.size > 3 * 1024 * 1024
    ) {
      el('hero-feedback').textContent = t.designerLogoFormat;
      return;
    }
    uploading = true;
    updateControls();
    try {
      const data = new FormData();
      data.append('hero', file);
      const result = await api('/hero', data, AbortSignal.timeout(30000));
      draft.hero = { action: 'replace', assetId: result.assetId };
      el('hero-feedback').textContent =
        lang === 'ar' ? 'تم رفع الصورة إلى المسودة.' : 'Artwork uploaded to your draft.';
      changed();
    } catch (error) {
      el('hero-feedback').textContent = error.message || t.designerLogoInvalid;
    } finally {
      uploading = false;
      updateControls();
    }
  });
  el('remove-hero').addEventListener('click', () => {
    draft.hero = { action: 'remove' };
    el('hero-file').value = '';
    el('hero-feedback').textContent = '';
    changed();
  });
  root.querySelectorAll('input[name="cardTheme"]').forEach((input) =>
    input.addEventListener('change', () => {
      const theme = themes.find((entry) => entry.id === input.value);
      draft.cardTheme = theme.id;
      previewSelectors();
      updateControls();
      changed();
    }),
  );
  root.querySelectorAll('input[name="stampIcon"]').forEach((input) =>
    input.addEventListener('change', () => {
      draft.stampIcon = input.value;
      changed();
    }),
  );
  const setPoints = (value) => {
    if (Number.isInteger(value) && value >= 0 && value <= 1000000) {
      points = value;
      changed();
    }
  };
  el('preview-points').addEventListener('input', (event) => setPoints(Number(event.target.value)));
  el('preview-slider').addEventListener('input', (event) => setPoints(Number(event.target.value)));
  el('preview-level').addEventListener('change', (event) =>
    setPoints(draft.tiers[Number(event.target.value)].minPoints),
  );

  async function uploadLogo(file) {
    if (!file || uploading || saving) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      el('logo-feedback').textContent = t.designerLogoFormat;
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      el('logo-feedback').textContent = t.designerLogoSize;
      return;
    }
    uploading = true;
    updateControls();
    el('logo-dropzone').classList.add('uploading');
    el('logo-feedback').textContent = t.designerUploading;
    try {
      const data = new FormData();
      data.append('logo', file);
      const result = await api('/logo', data, AbortSignal.timeout(30000));
      draft.logo = { action: 'replace', assetId: result.assetId };
      logoUrl = result.url;
      el('uploaded-logo').src = logoUrl;
      el('logo-feedback').textContent = t.designerUploaded;
      changed();
    } catch (error) {
      el('logo-feedback').textContent = error.status ? error.message : t.designerLogoInvalid;
    } finally {
      uploading = false;
      el('logo-dropzone').classList.remove('uploading');
      updateControls();
    }
  }
  el('logo-file').addEventListener('change', (event) => uploadLogo(event.target.files[0]));
  el('logo-dropzone').addEventListener('dragover', (event) => {
    event.preventDefault();
    el('logo-dropzone').classList.add('dragging');
  });
  el('logo-dropzone').addEventListener('dragleave', () =>
    el('logo-dropzone').classList.remove('dragging'),
  );
  el('logo-dropzone').addEventListener('drop', (event) => {
    event.preventDefault();
    el('logo-dropzone').classList.remove('dragging');
    uploadLogo(event.dataTransfer.files[0]);
  });
  el('remove-logo').addEventListener('click', () => {
    draft.logo = { action: 'remove' };
    logoUrl = null;
    el('logo-file').value = '';
    el('uploaded-logo').src = '/assets/wallet-logo.png';
    el('preview-logo').hidden = true;
    el('logo-feedback').textContent = t.designerLogoRemoved;
    changed();
  });

  root
    .querySelectorAll('[data-step]')
    .forEach((button) => button.addEventListener('click', () => goTo(Number(button.dataset.step))));
  el('previous-step').addEventListener('click', () => goTo(step === 3 ? 1 : Math.max(0, step - 1)));
  el('next-step').addEventListener('click', () => goTo(Math.min(3, step + 1)));
  el('reload-design').addEventListener('click', () => {
    if (lastErrorStatus === 409) {
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        /* Optional tab storage. */
      }
    }
    location.reload();
  });
  el('designer-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving || uploading) return;
    const error = validation();
    if (error) {
      setStep(error.step);
      message(error.text, true);
      return;
    }
    for (let index = 0; index < 3; index++) {
      const invalid = root.querySelector(
        `[data-panel="${index}"] input:invalid, [data-panel="${index}"] textarea:invalid`,
      );
      if (invalid) {
        setStep(index);
        invalid.reportValidity();
        return;
      }
    }
    saving = true;
    updateControls();
    el('publish-design').classList.add('loading');
    el('publish-design').querySelector('span').textContent = t.designerPublishing;
    const controls = Array.from(root.querySelectorAll('input,textarea,select,button')).map(
      (control) => ({ control, disabled: control.disabled }),
    );
    controls.forEach(({ control }) => {
      control.disabled = true;
    });
    message('');
    try {
      const result = await api('', draft, AbortSignal.timeout(35000));
      draft = clone(result.settings);
      published = clone(result.settings);
      logoUrl = result.logoUrl;
      config.cardCount = result.cardCount;
      if (draft.stampIcon !== 'custom') root.querySelector('.custom-icon-option')?.remove();
      renderFields();
      renderReview();
      changed();
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        /* Optional tab storage. */
      }
      message(
        result.changed
          ? t.designerSaved.replace('{count}', number.format(result.affectedCards))
          : t.designerNoChanges,
      );
      el('reload-design').hidden = true;
    } catch (failure) {
      lastErrorStatus = failure.status || 0;
      message(failure.status ? failure.message : t.designerSaveUncertain, true);
      el('reload-design').hidden = ![401, 403, 409].includes(lastErrorStatus);
    } finally {
      controls.forEach(({ control, disabled }) => {
        control.disabled = disabled;
      });
      saving = false;
      el('publish-design').classList.remove('loading');
      el('publish-design').querySelector('span').textContent = t.designerPublish;
      updateControls();
    }
  });

  if (matchMedia('(max-width: 1000px)').matches) el('designer-preview').open = false;
  renderFields();
  setStep(step);
  changed();
})();
