const db = new Dexie('GuadanasPOS_DB');

db.version(3).stores({
  usuarios: 'id, email, rol',
  repuestos: 'id, codigo, nombre, categoria, updated_at, sincronizado',
  repuestos_eliminados: 'id',
  ventas: 'id, usuario_id, metodo_pago, estado, created_at, sincronizado',
  detalle_ventas: 'id, venta_id, repuesto_id, sincronizado',
  gastos: 'id, usuario_id, categoria, created_at, sincronizado',
  auditoria_logs: 'id, usuario_id, tabla_afectada, fecha_hora, sincronizado'
});

function getSession() {
  const raw = localStorage.getItem('sesion_guadanas');
  return raw ? JSON.parse(raw) : null;
}

async function registrarAuditoria(tabla, registroId, accion, anterior, nuevo) {
  const sesion = getSession();
  if (!sesion) return;

  await db.auditoria_logs.put({
    id: crypto.randomUUID(),
    usuario_id: sesion.usuario.id,
    tabla_afectada: tabla,
    registro_id: registroId,
    accion: accion,
    detalle_anterior: anterior,
    detalle_nuevo: nuevo,
    fecha_hora: new Date().toISOString(),
    sincronizado: 0
  });
}

async function limpiarBaseLocalPorCambioCuenta() {
  await Promise.all([
    db.usuarios.clear(),
    db.repuestos.clear(),
    db.repuestos_eliminados.clear(),
    db.ventas.clear(),
    db.detalle_ventas.clear(),
    db.gastos.clear(),
    db.auditoria_logs.clear()
  ]);
  localStorage.removeItem('ultima_sync');
}

window.getSession = getSession;
window.registrarAuditoria = registrarAuditoria;
window.limpiarBaseLocalPorCambioCuenta = limpiarBaseLocalPorCambioCuenta;