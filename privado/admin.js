(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let clientes = [];
  let editandoId = null;     // null = creando
  let equiposDeId = null;
  let sesionesDeId = null;
  let timerSesiones = null;

  // ---------------------------------------------------------------- utilidades
  async function api(url, metodo = 'GET', cuerpo) {
    const r = await fetch(url, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', 'X-Panel': '1' },
      credentials: 'same-origin',
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    });
    if (r.status === 401) { location.href = '/login'; throw new Error('Sesión vencida'); }
    const datos = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(datos.error || 'Error inesperado');
    return datos;
  }

  let temporizador;
  function aviso(texto, error = false) {
    const t = $('#toast');
    t.textContent = texto;
    t.className = 'visible' + (error ? ' err' : '');
    clearTimeout(temporizador);
    temporizador = setTimeout(() => { t.className = ''; }, 3500);
  }

  const fmtFecha = (s) => { const [y, m, d] = s.split('-'); return `${d}/${m}/${y}`; };
  const fmtHora = (iso) => new Date(iso).toLocaleString('es-CO',
    { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' });
  const corto = (s) => (s && s.length > 14 ? s.slice(0, 12) + '…' : s || '');

  const ETIQUETA_PAGO = { AL_DIA: 'Al día', EN_GRACIA: 'En gracia', VENCIDO: 'Vencido', VITALICIA: 'Vitalicia' };
  const ETIQUETA_LOG = {
    OK: 'Acceso', EQUIPO_REGISTRADO: 'Equipo nuevo registrado', TOKEN_INVALIDO: 'Token inválido',
    SUSPENDIDA: 'Suspendida', VENCIDA: 'Vencida', LIMITE_EQUIPOS: 'Límite de equipos',
    SESION_ABIERTA: 'Inicio de sesión', LIMITE_SESIONES: 'Límite de sesiones (rechazado)',
    SESION_CERRADA: 'Sesión cerrada (reintento rechazado)',
  };

  function textoOffline(c) {
    const ult = c.ultima_conexion ? `última conexión: ${fmtHora(c.ultima_conexion)}` : 'aún sin conexiones';
    return `sin conexión: hasta ${c.dias_offline} d · ${ult}`;
  }

  function textoDias(c) {
    if (c.tipo === 'VITALICIA') return textoOffline(c);
    const n = c.dias_para_corte;
    if (n > 0) return `vence en ${n} día${n === 1 ? '' : 's'}`;
    if (n === 0) return 'vence hoy';
    return `vencida hace ${-n} día${n === -1 ? '' : 's'}`;
  }

  // ---------------------------------------------------------------- tabla de clientes
  function pintarClientes() {
    const activos = clientes.filter((c) => c.estado === 'ACTIVO').length;
    const vencidos = clientes.filter((c) => c.estado_pago === 'VENCIDO').length;
    const enGracia = clientes.filter((c) => c.estado_pago === 'EN_GRACIA').length;
    $('#resumen').innerHTML =
      `<div class="dato"><b>${clientes.length}</b><span>Clientes</span></div>` +
      `<div class="dato"><b>${activos}</b><span>Activos</span></div>` +
      `<div class="dato"><b>${clientes.length - activos}</b><span>Suspendidos</span></div>` +
      `<div class="dato"><b>${enGracia}</b><span>En gracia</span></div>` +
      `<div class="dato"><b>${vencidos}</b><span>Cuota vencida</span></div>`;

    $('#cuerpo').innerHTML = clientes.map((c) => `
      <tr class="${c.estado === 'SUSPENDIDO' ? 'suspendido' : ''}">
        <td><strong>${esc(c.nombre_tienda)}</strong><div class="sub">${esc(c.contacto)}</div></td>
        <td><code>${esc(c.token_licencia)}</code>
            <button class="mini" data-accion="copiar" data-id="${c.id_cliente}">Copiar</button></td>
        <td>${c.equipos_usados} / ${c.limite_equipos}</td>
        <td>${c.sesiones_activas} / ${c.limite_sesiones}</td>
        <td>${c.tipo === 'VITALICIA' ? '' : fmtFecha(c.fecha_corte)}
            <span class="badge pago-${c.estado_pago}">${ETIQUETA_PAGO[c.estado_pago]}</span>
            <div class="sub">${textoDias(c)}</div>
            ${c.tipo === 'VITALICIA' ? '' : `<div class="sub">${textoOffline(c)}</div>`}</td>
        <td><span class="badge est-${c.estado}">${c.estado === 'ACTIVO' ? 'Activo' : 'Suspendido'}</span></td>
        <td class="acciones">
          <button class="mini" data-accion="editar" data-id="${c.id_cliente}">Editar</button>
          <button class="mini" data-accion="equipos" data-id="${c.id_cliente}">Equipos</button>
          <button class="mini" data-accion="sesiones" data-id="${c.id_cliente}">Sesiones</button>
          <button class="mini" data-accion="rescate" data-id="${c.id_cliente}">Rescate admin</button>
          ${c.tipo === 'VITALICIA' ? '' : `<button class="mini ok" data-accion="pago" data-id="${c.id_cliente}">Pago +30 d</button>`}
          <button class="mini ${c.estado === 'ACTIVO' ? 'peligro' : 'ok'}" data-accion="estado" data-id="${c.id_cliente}">
            ${c.estado === 'ACTIVO' ? 'Suspender' : 'Activar'}</button>
        </td>
      </tr>`).join('') || '<tr><td colspan="7">Aún no hay clientes. Cree el primero con «Nuevo cliente».</td></tr>';
  }

  function pintarLog(filas) {
    $('#cuerpo-log').innerHTML = filas.map((l) => `
      <tr>
        <td>${fmtHora(l.fecha)}</td>
        <td>${esc(l.nombre_tienda || '— (token ' + (l.token_parcial || '?') + '…)')}</td>
        <td>${esc(ETIQUETA_LOG[l.codigo] || l.codigo)}</td>
        <td><code>${esc(corto(l.hardware_id))}</code></td>
        <td>${esc(l.ip || '')}</td>
      </tr>`).join('') || '<tr><td colspan="5">Sin actividad todavía.</td></tr>';
  }

  async function cargar() {
    try {
      const [cl, lg] = await Promise.all([api('/admin/api/clientes'), api('/admin/api/log?limit=50')]);
      clientes = cl;
      pintarClientes();
      pintarLog(lg);
    } catch (e) { aviso(e.message, true); }
  }

  // ---------------------------------------------------------------- crear / editar
  function abrirCliente(c) {
    editandoId = c ? c.id_cliente : null;
    $('#titulo-cliente').textContent = c ? 'Editar cliente' : 'Nuevo cliente';
    $('#f-nombre').value = c ? c.nombre_tienda : '';
    $('#f-limite').value = c ? c.limite_equipos : 1;
    $('#f-sesiones').value = c ? c.limite_sesiones : 3;
    $('#f-fecha').value = c ? c.fecha_corte : '';
    $('#f-tipo').value = c ? c.tipo : 'CUOTA';
    $('#f-offline').value = c ? c.dias_offline : 3;
    ajustarTipo();
    $('#f-contacto').value = c ? c.contacto : '';
    $('#f-notas').value = c ? c.notas : '';
    $('#btn-regenerar').hidden = !c;
    $('#err-cliente').textContent = '';
    $('#dlg-cliente').showModal();
  }

  function ajustarTipo() { $('#lbl-fecha').hidden = $('#f-tipo').value === 'VITALICIA'; }
  $('#f-tipo').addEventListener('change', ajustarTipo);

  $('#btn-nuevo').addEventListener('click', () => abrirCliente(null));
  $('#btn-cancelar-cliente').addEventListener('click', () => $('#dlg-cliente').close());

  $('#form-cliente').addEventListener('submit', async (e) => {
    e.preventDefault();
    const datos = {
      nombre_tienda: $('#f-nombre').value,
      limite_equipos: Number($('#f-limite').value),
      limite_sesiones: Number($('#f-sesiones').value),
      fecha_corte: $('#f-fecha').value || undefined,
      tipo: $('#f-tipo').value,
      dias_offline: Number($('#f-offline').value),
      contacto: $('#f-contacto').value,
      notas: $('#f-notas').value,
    };
    try {
      if (editandoId) {
        await api(`/admin/api/clientes/${editandoId}`, 'PUT', datos);
        aviso('Cliente actualizado');
      } else {
        await api('/admin/api/clientes', 'POST', datos);
        aviso('Cliente creado. Copie su token de licencia.');
      }
      $('#dlg-cliente').close();
      cargar();
    } catch (err) { $('#err-cliente').textContent = err.message; }
  });

  $('#btn-regenerar').addEventListener('click', async () => {
    if (!confirm('Se generará un token nuevo y el anterior dejará de funcionar. ¿Continuar?')) return;
    try {
      const r = await api(`/admin/api/clientes/${editandoId}/regenerar-token`, 'POST');
      aviso('Token nuevo: ' + r.token_licencia);
      $('#dlg-cliente').close();
      cargar();
    } catch (err) { $('#err-cliente').textContent = err.message; }
  });

  // ---------------------------------------------------------------- equipos
  async function abrirEquipos(id) {
    equiposDeId = id;
    const c = clientes.find((x) => x.id_cliente === id);
    $('#titulo-equipos').textContent = `Equipos de ${c ? c.nombre_tienda : ''}`;
    await pintarEquipos();
    $('#dlg-equipos').showModal();
  }

  async function pintarEquipos() {
    const lista = await api(`/admin/api/clientes/${equiposDeId}/equipos`);
    $('#cuerpo-equipos').innerHTML = lista.map((q) => `
      <tr>
        <td>${esc(q.nombre_equipo || '(sin nombre)')}</td>
        <td><code>${esc(corto(q.hardware_id))}</code></td>
        <td>${fmtHora(q.ultima_vez)}</td>
        <td><button class="mini peligro" data-eid="${q.id}">Quitar</button></td>
      </tr>`).join('') || '<tr><td colspan="4">Ningún equipo registrado todavía.</td></tr>';
  }

  $('#cuerpo-equipos').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-eid]');
    if (!b) return;
    if (!confirm('¿Quitar este equipo? Podrá registrarse otro en su lugar.')) return;
    try {
      await api(`/admin/api/clientes/${equiposDeId}/equipos/${b.dataset.eid}`, 'DELETE');
      await pintarEquipos();
      cargar();
    } catch (err) { aviso(err.message, true); }
  });

  $('#btn-limpiar').addEventListener('click', async () => {
    if (!confirm('¿Quitar TODOS los equipos registrados? Se volverán a registrar al próximo inicio de sesión.')) return;
    try {
      await api(`/admin/api/clientes/${equiposDeId}/equipos`, 'DELETE');
      await pintarEquipos();
      cargar();
      aviso('Equipos limpiados');
    } catch (err) { aviso(err.message, true); }
  });

  $('#btn-cerrar-equipos').addEventListener('click', () => $('#dlg-equipos').close());

  // ---------------------------------------------------------------- sesiones activas
  async function pintarSesiones() {
    const lista = await api(`/admin/api/clientes/${sesionesDeId}/sesiones`);
    const c = clientes.find((x) => x.id_cliente === sesionesDeId);
    $('#resumen-sesiones').textContent =
      `${lista.length} activa${lista.length === 1 ? '' : 's'} de ${c ? c.limite_sesiones : '?'} permitidas`;
    $('#cuerpo-sesiones').innerHTML = lista.map((q) => `
      <tr>
        <td>${esc(q.usuario || '(sin nombre)')}<div class="sub">${esc(q.rol || '')}</div></td>
        <td>${esc(q.nombre_equipo || corto(q.hardware_id))}<div class="sub">${esc(q.origen || '')}</div></td>
        <td>${fmtHora(q.iniciada)}</td>
        <td>${fmtHora(q.ultimo_latido)}</td>
        <td><button class="mini peligro" data-sid="${q.id}">Cerrar</button></td>
      </tr>`).join('') || '<tr><td colspan="5">No hay sesiones activas.</td></tr>';
  }

  async function abrirSesiones(id) {
    sesionesDeId = id;
    const c = clientes.find((x) => x.id_cliente === id);
    $('#titulo-sesiones').textContent = `Sesiones de ${c ? c.nombre_tienda : ''}`;
    await pintarSesiones();
    $('#dlg-sesiones').showModal();
    clearInterval(timerSesiones);
    // Se refresca solo mientras la ventana esta abierta
    timerSesiones = setInterval(() => { pintarSesiones().catch(() => {}); }, 15000);
  }

  function cerrarVentanaSesiones() {
    clearInterval(timerSesiones);
    $('#dlg-sesiones').close();
    cargar();
  }

  $('#dlg-sesiones').addEventListener('close', () => clearInterval(timerSesiones));
  $('#btn-cerrar-sesiones').addEventListener('click', cerrarVentanaSesiones);

  $('#cuerpo-sesiones').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-sid]');
    if (!b) return;
    if (!confirm('¿Cerrar esta sesión? El usuario será desconectado en el próximo latido.')) return;
    try {
      await api(`/admin/api/clientes/${sesionesDeId}/sesiones/${b.dataset.sid}/cerrar`, 'POST');
      await pintarSesiones();
      aviso('Sesión cerrada');
    } catch (err) { aviso(err.message, true); }
  });

  $('#btn-cerrar-todas').addEventListener('click', async () => {
    if (!confirm('¿Cerrar TODAS las sesiones de este cliente? Se desconectará a todos sus usuarios.')) return;
    try {
      const r = await api(`/admin/api/clientes/${sesionesDeId}/sesiones/cerrar-todas`, 'POST');
      await pintarSesiones();
      aviso(`Sesiones cerradas: ${r.cerradas}`);
    } catch (err) { aviso(err.message, true); }
  });

  // ---------------------------------------------------------------- rescate del administrador del almacén
  let rescateDeId = null;
  async function pintarRescates() {
    const lista = await api(`/admin/api/clientes/${rescateDeId}/codigos-recuperacion`);
    $('#cuerpo-rescate').innerHTML = lista.map((q) => `
      <tr>
        <td>${fmtHora(q.emitido_en)}</td>
        <td>${esc(q.usuario)}</td>
        <td>${esc(q.nombre_equipo || '')} <code>${esc(q.equipo)}</code></td>
        <td>${fmtHora(q.expira_en)} ${q.vigente ? '<span class="badge est-ACTIVO">vigente</span>' : ''}</td>
      </tr>`).join('') || '<tr><td colspan="4">Aún no se ha emitido ninguno.</td></tr>';
  }

  async function abrirRescate(id) {
    rescateDeId = id;
    const c = clientes.find((x) => x.id_cliente === id);
    $('#titulo-rescate').textContent = `Rescate del administrador · ${c ? c.nombre_tienda : ''}`;
    const equipos = await api(`/admin/api/clientes/${id}/equipos`);
    if (!equipos.length) { aviso('Este cliente aún no tiene equipos registrados: el almacén debe haber iniciado al menos una vez', true); return; }
    $('#r-equipo').innerHTML = equipos.map((q) =>
      `<option value="${q.id}">${esc(q.nombre_equipo || '(sin nombre)')} · ${esc(q.hardware_id.slice(0, 8))} · último acceso ${esc(fmtHora(q.ultima_vez))}</option>`).join('');
    $('#r-usuario').value = ''; $('#r-horas').value = '4';
    $('#err-rescate').textContent = ''; $('#rescate-resultado').hidden = true; $('#r-codigo').value = '';
    $('#form-rescate').hidden = false;
    await pintarRescates();
    $('#dlg-rescate').showModal();
  }

  $('#form-rescate').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#err-rescate').textContent = '';
    try {
      const r = await api(`/admin/api/clientes/${rescateDeId}/codigo-recuperacion`, 'POST',
        { equipo_id: Number($('#r-equipo').value), usuario: $('#r-usuario').value, horas: Number($('#r-horas').value) });
      $('#r-codigo').value = r.codigo;
      $('#r-vence').textContent = `Para el usuario «${r.usuario}» en el equipo «${r.equipo || ''}». Vence el ${fmtHora(r.expira_en)} y sirve una sola vez.`;
      $('#form-rescate').hidden = true; $('#rescate-resultado').hidden = false;
      await pintarRescates();
    } catch (err) { $('#err-rescate').textContent = err.message; }
  });
  $('#btn-copiar-rescate').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#r-codigo').value); aviso('Código copiado'); }
    catch { $('#r-codigo').select(); aviso('Selecciónelo y cópielo con Ctrl+C', true); }
  });
  $('#btn-cerrar-rescate').addEventListener('click', () => $('#dlg-rescate').close());
  $('#dlg-rescate').addEventListener('close', () => { $('#r-codigo').value = ''; });   // el código no queda en pantalla

  // ---------------------------------------------------------------- acciones de la tabla
  $('#cuerpo').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-accion]');
    if (!b) return;
    const id = Number(b.dataset.id);
    const c = clientes.find((x) => x.id_cliente === id);
    if (!c) return;

    try {
      switch (b.dataset.accion) {
        case 'copiar':
          await navigator.clipboard.writeText(c.token_licencia);
          aviso('Token copiado');
          break;
        case 'editar':
          abrirCliente(c);
          break;
        case 'equipos':
          await abrirEquipos(id);
          break;
        case 'sesiones':
          await abrirSesiones(id);
          break;
        case 'rescate':
          await abrirRescate(id);
          break;
        case 'pago':
          if (confirm(`Registrar pago de ${c.nombre_tienda}: extender la fecha de corte 30 días?`)) {
            const r = await api(`/admin/api/clientes/${id}/renovar`, 'POST', { dias: 30 });
            aviso('Nueva fecha de corte: ' + fmtFecha(r.fecha_corte));
            cargar();
          }
          break;
        case 'estado': {
          const nuevo = c.estado === 'ACTIVO' ? 'SUSPENDIDO' : 'ACTIVO';
          const pregunta = nuevo === 'SUSPENDIDO'
            ? `¿Suspender la licencia de ${c.nombre_tienda}? Sus equipos no podrán iniciar sesión.`
            : `¿Reactivar la licencia de ${c.nombre_tienda}?`;
          if (confirm(pregunta)) {
            await api(`/admin/api/clientes/${id}/estado`, 'POST', { estado: nuevo });
            aviso(nuevo === 'ACTIVO' ? 'Licencia activada' : 'Licencia suspendida');
            cargar();
          }
          break;
        }
      }
    } catch (err) { aviso(err.message, true); }
  });

  $('#btn-salir').addEventListener('click', async () => {
    try { await api('/admin/logout', 'POST'); } catch { /* ignorar */ }
    location.href = '/login';
  });

  cargar();
})();
