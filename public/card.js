(() => {
  const card = document.querySelector('[data-card-version]');
  if (!card) return;
  const version = card.dataset.cardVersion;
  let polling = false;
  let stopped = false;
  async function check() {
    if (polling || stopped || document.hidden || !navigator.onLine) return;
    polling = true;
    try {
      const response = await fetch(card.dataset.stateUrl, {
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 404) stopped = true;
      if (response.ok && (await response.json()).version !== version) location.reload();
    } catch {
      /* An intermittent connection must not erase the visible card. */
    } finally {
      polling = false;
    }
  }
  setInterval(check, 5000);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('online', check);
})();
