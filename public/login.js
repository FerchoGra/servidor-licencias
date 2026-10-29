document.getElementById('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('msg');
  msg.textContent = '';
  try {
    const r = await fetch('/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ password: document.getElementById('clave').value }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { msg.textContent = d.error || 'No se pudo iniciar sesión'; return; }
    location.href = '/admin';
  } catch {
    msg.textContent = 'No hay conexión con el servidor';
  }
});
