const API_URL = 'https://api-repuestos-guadanas.onrender.com';
let syncEnCurso = false;
let syncPendienteReintento = false;

/**
 * Ejecuta el ciclo de sincronización (PUSH inmediato -> PULL en segundo plano).
 * Si no hay internet, retorna al instante sin bloquear la aplicación.
 */
async function sincronizarDatos() {
  if (!navigator.onLine) return;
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
    // FASE 1: PUSH (Subir cambios locales pendientes al servidor)
    const [
      repuestosPendientes,
      eliminadosPendientes,
      ventasPendientes,
      gastosPendientes,
      logsPendientes
    ] = await Promise.all([
      db.repuestos.where('sincronizado').equals(0).toArray(),
      db.repuestos_eliminados.toArray(),
      db.ventas.where('sincronizado').equals(0).toArray(),
      db.gastos.where('sincronizado').equals(0).toArray(),
      db.auditoria_logs.where('sincronizado').equals(0).toArray()
    ]);

    for (const v of ventasPendientes) {
      v.detalles = await db.detalle_ventas.where('venta_id').equals(v.id).toArray();
    }

    if (
      repuestosPendientes.length > 0 ||
      eliminadosPendientes.length > 0 ||
      ventasPendientes.length > 0 ||
      gastosPendientes.length > 0 ||
      logsPendientes.length > 0
    ) {
      const resPush = await fetch(`${API_URL}/sync/push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${sesion.access_token}`
        },
        body: JSON.stringify({
          repuestos: repuestosPendientes,
          eliminados: eliminadosPendientes.map(e => e.id),
          ventas: ventasPendientes,
          gastos: gastosPendientes,
          auditoria: logsPendientes
        })
      });

      if (resPush.ok) {
        await Promise.all([
          ...repuestosPendientes.map(r => db.repuestos.update(r.id, { sincronizado: 1 })),
          eliminadosPendientes.length > 0
            ? db.repuestos_eliminados.bulkDelete(eliminadosPendientes.map(e => e.id))
            : Promise.resolve(),
          ...ventasPendientes.map(v => db.ventas.update(v.id, { sincronizado: 1 })),
          ...gastosPendientes.map(g => db.gastos.update(g.id, { sincronizado: 1 })),
          ...logsPendientes.map(l => db.auditoria_logs.update(l.id, { sincronizado: 1 }))
        ]);

        // Refresca la UI de inmediato para que cambie a "Respaldado" sin esperar el PULL
        if (typeof renderizarTodo === 'function') await renderizarTodo();
      }
    }

    // FASE 2: PULL (Descargar novedades del equipo)
    if (btnSync) btnSync.textContent = 'Actualizando...';
    const resPull = await fetch(`${API_URL}/sync/pull`, {
      headers: { 'Authorization': `Bearer ${sesion.access_token}` }
    });

    if (resPull.ok) {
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
    }
  } catch (err) {
    console.warn('Sincronización en espera (modo offline):', err);
  } finally {
    syncEnCurso = false;
    if (btnSync) btnSync.textContent = 'Sincronizar';
    if (typeof renderizarTodo === 'function') await renderizarTodo();

    if (syncPendienteReintento) {
      syncPendienteReintento = false;
      sincronizarDatos();
    }
  }
}

// Dispara sincronización automática cuando vuelve internet o cuando el usuario regresa a la pestaña
window.addEventListener('online', sincronizarDatos);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && navigator.onLine && getSession()) {
    sincronizarDatos();
  }
});

// Mantiene el servidor activo cada 4 minutos solo mientras la app esté abierta y haya internet
setInterval(() => {
  if (document.visibilityState === 'visible' && navigator.onLine && getSession()) {
    fetch(`${API_URL}/health`).catch(() => {});
  }
}, 240000);