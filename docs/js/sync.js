/**
 * PROPÓSITO DEL ARCHIVO:
 * Motor de sincronización bidireccional (PUSH y PULL) entre la base de datos local del navegador (IndexedDB)
 * y el servidor en la nube (FastAPI + PostgreSQL en Render).
 * Sube primero los cambios creados sin internet (sincronizado === 0) y luego descarga la información
 * más reciente del taller para mantener todos los dispositivos del equipo al día.
 */

// URL base del servidor backend desplegado en Render
const API_URL = 'https://api-repuestos-guadanas.onrender.com';

/**
 * Ejecuta el ciclo completo de sincronización (Subida PUSH -> Descarga PULL).
 */
async function sincronizarDatos() {
  // Si el dispositivo no tiene internet o no hay sesión iniciada, cancela silenciosamente
  if (!navigator.onLine) return;
  const sesion = getSession();
  if (!sesion) return;

  const btnSync = document.getElementById('btn-sync');
  if (btnSync) btnSync.textContent = 'Sincronizando...';

  try {
    // =========================================================================
    // FASE 1: PUSH (Subir cambios locales pendientes al servidor)
    // =========================================================================
    const repuestosPendientes = await db.repuestos.where('sincronizado').equals(0).toArray();
    const eliminadosPendientes = await db.repuestos_eliminados.toArray();
    const ventasPendientes = await db.ventas.where('sincronizado').equals(0).toArray();
    const gastosPendientes = await db.gastos.where('sincronizado').equals(0).toArray();
    const logsPendientes = await db.auditoria_logs.where('sincronizado').equals(0).toArray();

    // Adjunta los detalles (productos vendidos) dentro de cada venta pendiente antes de enviarla
    for (const v of ventasPendientes) {
      v.detalles = await db.detalle_ventas.where('venta_id').equals(v.id).toArray();
    }

    // Solo hace la petición POST si realmente hay algún dato nuevo o modificado pendiente por subir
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

      // Si el servidor confirmó la recepción, marca todos esos registros locales como sincronizados (1)
      if (resPush.ok) {
        for (const r of repuestosPendientes) await db.repuestos.update(r.id, { sincronizado: 1 });
        if (eliminadosPendientes.length > 0) {
          await db.repuestos_eliminados.bulkDelete(eliminadosPendientes.map(e => e.id));
        }
        for (const v of ventasPendientes) await db.ventas.update(v.id, { sincronizado: 1 });
        for (const g of gastosPendientes) await db.gastos.update(g.id, { sincronizado: 1 });
        for (const l of logsPendientes) await db.auditoria_logs.update(l.id, { sincronizado: 1 });
      }
    }

    // =========================================================================
    // FASE 2: PULL (Descargar datos actualizados desde el servidor)
    // =========================================================================
    const resPull = await fetch(`${API_URL}/sync/pull`, {
      headers: { 'Authorization': `Bearer ${sesion.access_token}` }
    });

    if (resPull.ok) {
      const data = await resPull.json();

      // Actualiza los datos del usuario actual (por ejemplo, si recibió una invitación de equipo)
      if (data.usuario_actual) {
        sesion.usuario = { ...sesion.usuario, ...data.usuario_actual };
        localStorage.setItem('sesion_guadanas', JSON.stringify(sesion));
        if (typeof actualizarBannerInvitacionYEquipo === 'function') {
          actualizarBannerInvitacionYEquipo(sesion);
        }
      }

      // Guarda o actualiza la lista de usuarios del equipo
      if (data.usuarios) await db.usuarios.bulkPut(data.usuarios);

      // Sincroniza el inventario: elimina localmente los repuestos que otro admin borró en la nube
      if (data.repuestos) {
        const idsServidor = new Set(data.repuestos.map(r => r.id));
        const localesSincronizados = await db.repuestos.where('sincronizado').equals(1).toArray();
        for (const loc of localesSincronizados) {
          if (!idsServidor.has(loc.id)) {
            await db.repuestos.delete(loc.id);
          }
        }
        // Inserta o actualiza los repuestos descargados marcándolos como sincronizados (1)
        await db.repuestos.bulkPut(data.repuestos.map(r => ({ ...r, sincronizado: 1 })));
      }

      // Guarda ventas y sus respectivos detalles en IndexedDB
      if (data.ventas) {
        for (const v of data.ventas) {
          const { detalles, ...ventaCabecera } = v;
          await db.ventas.put({ ...ventaCabecera, sincronizado: 1 });
          if (detalles) {
            await db.detalle_ventas.bulkPut(detalles.map(d => ({ ...d, sincronizado: 1 })));
          }
        }
      }

      // Guarda gastos y registros de auditoría descargados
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
    // Restaura el texto del botón y refresca toda la interfaz con los datos nuevos
    if (btnSync) btnSync.textContent = 'Sincronizar';
    if (typeof renderizarTodo === 'function') renderizarTodo();
  }
}

// Dispara automáticamente la sincronización en cuanto el dispositivo recupera conexión a internet
window.addEventListener('online', sincronizarDatos);