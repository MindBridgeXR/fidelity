for (const form of document.querySelectorAll('.google-wallet-form')) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const error = form.querySelector('[role="alert"]');
    if (!button || button.disabled) return;
    button.disabled = true;
    if (error) error.hidden = true;
    try {
      const response = await fetch(form.action, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ csrfToken: new FormData(form).get('csrfToken') }),
      });
      if (!response.ok) throw new Error('SAVE_UNAVAILABLE');
      const data = await response.json();
      const url = new URL(data.saveUrl);
      if (url.origin !== 'https://pay.google.com' || !url.pathname.startsWith('/gp/v/save/'))
        throw new Error('INVALID_SAVE_URL');
      window.location.assign(url.href);
    } catch {
      if (error) error.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
}
