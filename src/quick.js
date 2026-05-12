const input = document.getElementById('quick-input');
const tagSelect = document.getElementById('quick-tag');

// Foco automático al mostrar la ventana
window.addEventListener('focus', () => input.focus());
input.focus();

input.addEventListener('keydown', async (e) => {
  if (e.key === 'Enter' && input.value.trim()) {
    await window.api.create({
      content: input.value.trim(),
      status: tagSelect.value
    });
    input.value = '';
    window.api.quickSaved();
  } else if (e.key === 'Escape') {
    window.api.quickClose();
  }
});
