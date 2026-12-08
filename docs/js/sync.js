const API_URL = 'https://api-repuestos-guadanas.onrender.com';
let syncEnCurso = false;
let syncPendienteReintento = false;

async function forzarCierrePorCuentaEliminada() {
  try {
    if (typeof limpiarBaseLocalPorCambioCuenta === 'function') {
      await limpiarBaseLocalPorCambioCuenta();
    } else if (typeof db !== 'undefined') {
      await Promise.all([
        db.usuarios.clear(),
        db.repuestos.clear(),
        db.repuestos_eliminados.clear(),
        db.ventas.clear(),
        db.detalle_ventas.clear(),
        db.gastos.clear(),
        db.auditoria_logs.clear()
      ]);
    }
  } catch (e) {
    console.warn('Error limpiando base local:', e);
  }
  localStorage.removeItem('sesion_guadanas');
  localStorage.removeItem('ultima_sync');
  alert('Esta cuenta ha sido eliminada. Todos los datos locales de este dispositivo fueron borrados.');
  location.reload();
}

async function enviarLotePush(sesion, cuerpo, etiquetaPaso) {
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

    if (res.status === 401) {
      await forzarCierrePorCuentaEliminada();
      throw new Error('CUENTA_ELIMINADA');
    }

    if (!res.ok) {
      const textoCrudo = await res.text();
      let detalle = `HTTP ${res.status}`;
      try {
        const jsonErr = JSON.parse(textoCrudo);
        detalle = jsonErr.detail || textoCrudo;
      } catch {
        detalle = textoCrudo || `HTTP ${res.status}`;
      }
      throw new Error(`[${etiquetaPaso}] ${detalle}`);
    }
    return true;
  } catch (err) {
    if (err.message === 'CUENTA_ELIMINADA') throw err;
    if (err.name === 'AbortError') {
      throw new Error(`[${etiquetaPaso}] Tiempo de espera agotado (30s).`);
    }
    if (err.message.startsWith('[')) throw err;
    throw new Error(`[${etiquetaPaso}] Error de red: ${err.message}`);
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
    // 1. Sube repuestos pendientes de 1 en 1
    const repuestosPendientes = await db.repuestos.where('sincronizado').equals(0).toArray();
    for (const rep of repuestosPendientes) {
      await enviarLotePush(
        sesion,
        { repuestos: [rep], eliminados: [], ventas: [], gastos: [], auditoria: [] },
        `Repuesto: ${rep.nombre || rep.codigo}`
      );
      await db.repuestos.update(rep.id, { sincronizado: 1 });
      if (typeof renderizarTodo === 'function') await renderizarTodo();
    }

    // 2. Sube eliminaciones pendientes
    const eliminadosPendientes = await db.repuestos_eliminados.toArray();
    if (eliminadosPendientes.length > 0) {
      await enviarLotePush(
        sesion,
        { repuestos: [], eliminados: eliminadosPendientes.map(e => e.id), ventas: [], gastos: [], auditoria: [] },
        'Productos eliminados'
      );
      await db.repuestos_eliminados.bulkDelete(eliminadosPendientes.map(e => e.id));
    }

    // 3. Sube ventas pendientes de 1 en 1 con payload normalizado
    const ventasPendientes = await db.ventas.where('sincronizado').equals(0).toArray();
    for (const v of ventasPendientes) {
      const detallesRaw = await db.detalle_ventas.where('venta_id').equals(v.id).toArray();
      const ventaLimpia = {
        id: String(v.id),
        usuario_id: sesion.usuario.id,
        cliente_nombre: v.cliente_nombre || 'Mostrador',
        metodo_pago: v.metodo_pago || 'Efectivo',
        total: Number(v.total || 0),
        estado: v.estado || 'COMPLETADA',
        created_at: v.created_at,
        updated_at: v.updated_at || v.created_at,
        detalles: detallesRaw.map(d => ({
          id: String(d.id),
          venta_id: String(v.id),
          repuesto_id: d.repuesto_id ? String(d.repuesto_id) : null,
          cantidad: Number(d.cantidad || 1),
          precio_unitario: Number(d.precio_unitario || 0),
          subtotal: Number(d.subtotal || 0)
        }))
      };
      await enviarLotePush(
        sesion,
        { repuestos: [], eliminados: [], ventas: [ventaLimpia], gastos: [], auditoria: [] },
        `Venta cliente: ${v.cliente_nombre || 'Mostrador'} ($${v.total})`
      );
      await db.ventas.update(v.id, { sincronizado: 1 });
      if (typeof renderizarTodo === 'function') await renderizarTodo();
    }

    // 4. Sube gastos pendientes de 1 en 1 con payload normalizado
    const gastosPendientes = await db.gastos.where('sincronizado').equals(0).toArray();
    for (const g of gastosPendientes) {
      const gastoLimpio = {
        id: String(g.id),
        usuario_id: sesion.usuario.id,
        categoria: g.categoria || 'Otros',
        descripcion: g.descripcion || '',
        monto: Number(g.monto || 0),
        metodo_pago: g.metodo_pago || 'Efectivo',
        created_at: g.created_at,
        updated_at: g.updated_at || g.created_at
      };
      await enviarLotePush(
        sesion,
        { repuestos: [], eliminados: [], ventas: [], gastos: [gastoLimpio], auditoria: [] },
        `Gasto: ${g.descripcion || g.categoria} ($${g.monto})`
      );
      await db.gastos.update(g.id, { sincronizado: 1 });
      if (typeof renderizarTodo === 'function') await renderizarTodo();
    }

    // 5. Sube auditoría pendiente de a 5
    const logsPendientes = await db.auditoria_logs.where('sincronizado').equals(0).toArray();
    for (let i = 0; i < logsPendientes.length; i += 5) {
      const lote = logsPendientes.slice(i, i + 5);
      await enviarLotePush(
        sesion,
        { repuestos: [], eliminados: [], ventas: [], gastos: [], auditoria: lote },
        `Auditoría (${lote.length} registros)`
      );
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

    if (resPull.status === 401) {
      await forzarCierrePorCuentaEliminada();
      return;
    }

    if (!resPull.ok) {
      const errPull = await resPull.text();
      throw new Error(`[Descarga PULL HTTP ${resPull.status}] ${errPull}`);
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
    if (err.message === 'CUENTA_ELIMINADA') return;
    console.warn('Error en sincronización:', err);
    if (esManual) {
      alert(`Falla exacta detectada:\n\n${err.message}`);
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