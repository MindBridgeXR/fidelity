(() => {
  let submitting = false;
  const button = document.querySelector('[data-resend-seconds]');
  if (button) {
    const until = Date.now() + Number(button.dataset.resendSeconds) * 1000;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      button.disabled = submitting || remaining > 0 || button.dataset.allowed !== 'true';
      button.textContent = remaining
        ? button.dataset.wait.replace('{seconds}', String(remaining))
        : button.dataset.ready;
    };
    update();
    setInterval(update, 1000);
  }
  document.querySelectorAll('form').forEach((form) =>
    form.addEventListener('submit', () => {
      submitting = true;
      document.querySelectorAll('form button').forEach((b) => (b.disabled = true));
    }),
  );
  const code = document.getElementById('code');
  if (code)
    code.addEventListener('input', () => {
      code.value = code.value
        .replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) - (c >= '۰' ? 1776 : 1632)))
        .replace(/[^0-9]/g, '')
        .slice(0, 6);
    });
})();
