(() => {
  const country = document.getElementById('country-code');
  const phone = document.getElementById('phone');
  if (!country || !phone) return;
  country.addEventListener('change', () => {
    phone.placeholder = country.selectedOptions[0]?.dataset.example || '';
  });
})();
