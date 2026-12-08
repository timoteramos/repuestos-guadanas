const API_URL = 'https://api-repuestos-guadanas.onrender.com';
let syncEnCurso = false;
let syncPendienteReintento = false;

async function enviarLotePush(sesion, cuerpo) {
  const controlador = new AbortController();
  const timerId = setTimeout(() => controlador.abort(), 30000);
  try {
    const res = await fetch(`${API_URL}/sync/push`, {
      method: 'POST',
      signal: controlador.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${sesion.access_token}`
      },
      body: JSON.stringify(cuerpo)
    });
    clearTimeout(timerId);
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Error ${res.status} al subir lote.`);
    }
    return true;
  } finally {
    clearTimeout(timerId);
  }
}

async function sincronizarDatos(esManual = false) {
  if (!navigator.onLine) {
    if (esManual) alert('No tienes conexión a internet. Los datos están guardados en el teléfono y subirán cuando tengas señal.');
    return;
  }
  const sesion = getSession();
  if (!sesion) return;

  if (syncEnCurso) {
    syncPendienteReintento = true;
    return;
  }

  syncEnCurso = true;
  const btnSync = document.getElementById('btn-sync');
  if (btnSync) btnSync.textContent = 'Subiendo...';

  try {
    // 1. Sube repuestos pendientes de a 2 (evita paquetes pesados por las fotos en red móvil)
    const repuestosPendientes = await db.repuestos.where('sincronizado').equals(0).toArray();
    for (let i = 0; i < repuestosPendientes.length; i += 2) {
      const lote = repuestosPendientes.slice(i, i + 2);
      await enviarLotePush(sesion, {
        repuestos: lote,
        eliminados: [],
        ventas: [],
        gastos: [],
        auditoria: []
      });
      await Promise.all(lote.map(r => db.repuestos.update(r.id, { sincronizado: 1 })));
      if (typeof renderizarTodo === 'function') await renderizarTodo();
    }

    // 2. Sube eliminaciones pendientes
    const eliminadosPendientes = await db.repuestos_eliminados.toArray();
    if (eliminadosPendientes.length > 0) {
      await enviarLotePush(sesion, {
        repuestos: [],
        eliminados: eliminadosPendientes.map(e => e.id),
        ventas: [],
        gastos: [],
        auditoria: []
      });
      await db.repuestos_eliminados.bulkDelete(eliminadosPendientes.map(e => e.id));
    }

    // 3. Sube ventas pendientes de a 3
    const ventasPendientes = await db.ventas.where('sincronizado').equals(0).toArray();
    for (const v of ventasPendientes) {
      v.detalles = await db.detalle_ventas.where('venta_id').equals(v.id).toArray();
    }
    for (let i = 0; i < ventasPendientes.length; i += 3) {
      const lote = ventasPendientes.slice(i, i + 3);
      await enviarLotePush(sesion, {
        repuestos: [],
        eliminados: [],
        ventas: lote,
        gastos: [],
        auditoria: []
      });
      await Promise.all(lote.map(v => db.ventas.update(v.id, { sincronizado: 1 })));
      if (typeof renderizarTodo === 'function') await renderizarTodo();
    }

    // 4. Sube gastos pendientes de a 5
    const gastosPendientes = await db.gastos.where('sincronizado').equals(0).toArray();
    for (let i = 0; i < gastosPendientes.length; i += 5) {
      const lote = gastosPendientes.slice(i, i + 5);
      await enviarLotePush(sesion, {
        repuestos: [],
        eliminados: [],
        ventas: [],
        gastos: lote,
        auditoria: []
      });
      await Promise.all(lote.map(g => db.gastos.update(g.id, { sincronizado: 1 })));
      if (typeof renderizarTodo === 'function') await renderizarTodo();
    }

    // 5. Sube registros de auditoría pendientes de a 10
    const logsPendientes = await db.auditoria_logs.where('sincronizado').equals(0).toArray();
    for (let i = 0; i < logsPendientes.length; i += 10) {
      const lote = logsPendientes.slice(i, i + 10);
      await enviarLotePush(sesion, {
        repuestos: [],
        eliminados: [],
        ventas: [],
        gastos: [],
        auditoria: lote
      });
      await Promise.all(lote.map(l => db.auditoria_logs.update(l.id, { sincronizado: 1 })));
      if (typeof renderizarTodo === 'function') await renderizarTodo();
    }

    // 6. Descarga novedades del servidor (PULL)
    if (btnSync) btnSync.textContent = 'Actualizando...';
    const controladorPull = new AbortController();
    const timerPull = setTimeout(() => controladorPull.abort(), 25000);
    const resPull = await fetch(`${API_URL}/sync/pull`, {
      signal: controladorPull.signal,
      headers: { 'Authorization': `Bearer ${sesion.access_token}` }
    });
    clearTimeout(timerPull);

    if (!resPull.ok) {
      const errPull = await resPull.json().catch(() => ({}));
      throw new Error(errPull.detail || `Error ${resPull.status} al descargar datos del servidor.`);
    }

    const data = await resPull.json();

    if (data.usuario_actual) {
      sesion.usuario = { ...sesion.usuario, ...data.usuario_actual };
      localStorage.setItem('sesion_guadanas', JSON.stringify(sesion));
      if (typeof actualizarBannerInvitacionYEquipo === 'function') {
        actualizarBannerInvitacionYEquipo(sesion);
      }
    }

    if (data.usuarios) await db.usuarios.bulkPut(data.usuarios);

    if (data.repuestos) {
      const idsServidor = new Set(data.repuestos.map(r => r.id));
      const localesSincronizados = await db.repuestos.where('sincronizado').equals(1).toArray();
      for (const loc of localesSincronizados) {
        if (!idsServidor.has(loc.id)) {
          await db.repuestos.delete(loc.id);
        }
      }
      await db.repuestos.bulkPut(data.repuestos.map(r => ({ ...r, sincronizado: 1 })));
    }

    if (data.ventas) {
      for (const v of data.ventas) {
        const { detalles, ...ventaCabecera } = v;
        await db.ventas.put({ ...ventaCabecera, sincronizado: 1 });
        if (detalles) {
          await db.detalle_ventas.bulkPut(detalles.map(d => ({ ...d, sincronizado: 1 })));
        }
      }
    }

    if (data.gastos) {
      await db.gastos.bulkPut(data.gastos.map(g => ({ ...g, sincronizado: 1 })));
    }

    if (data.auditoria) {
      await db.auditoria_logs.bulkPut(data.auditoria.map(a => ({ ...a, sincronizado: 1 })));
    }
    localStorage.setItem('ultima_sync', data.server_time);

    if (esManual) {
      alert('Sincronización completada correctamente. Todos los datos están respaldados en la nube.');
    }
  } catch (err) {
    console.warn('Error en sincronización:', err);
    if (esManual) {
      const msg = err.name === 'AbortError'
        ? 'La conexión tardó demasiado. Presiona "Sincronizar" nuevamente para continuar desde el lote pendiente.'
        : `No se pudo sincronizar con el servidor: ${err.message}`;
      alert(msg);
    }
  } finally {
    syncEnCurso = false;
    if (btnSync) btnSync.textContent = 'Sincronizar';
    if (typeof renderizarTodo === 'function') await renderizarTodo();

    if (syncPendienteReintento) {
      syncPendienteReintento = false;
      sincronizarDatos(false);
    }
  }
}

window.addEventListener('online', () => sincronizarDatos(false));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && navigator.onLine && getSession()) {
    sincronizarDatos(false);
  }
});

setInterval(() => {
  if (document.visibilityState === 'visible' && navigator.onLine && getSession()) {
    fetch(`${API_URL}/health`).catch(() => {});
  }
}, 240000);