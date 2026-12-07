(() => {
  const root = document.querySelector('[data-wallet-status]');
  if (!root) return;
  const config = JSON.parse(root.dataset.walletStatus);
  root.querySelectorAll('[data-retry-wallet]').forEach((button) =>
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const response = await fetch(
          window.fidelityUrl(
            `/api/staff/wallets/${button.dataset.retryWallet}/retry?lang=${config.lang}`,
          ),
          {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', 'x-csrf-token': config.csrfToken },
            body: '{}',
          },
        );
        if (!response.ok) throw new Error();
        location.reload();
      } catch {
        document.getElementById('wallet-feedback').textContent = config.failed;
        button.disabled = false;
      }
    }),
  );
})();
