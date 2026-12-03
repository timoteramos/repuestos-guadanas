/**
 * PROPÓSITO DEL ARCHIVO:
 * Configura la base de datos local en el navegador/celular del usuario utilizando Dexie.js (IndexedDB).
 * Esto permite que la aplicación funcione 100% sin internet (Offline-First), guardando localmente
 * usuarios, repuestos, ventas, gastos y registros de auditoría hasta que haya conexión para sincronizar.
 */

// Crea o abre la base de datos local llamada 'GuadanasPOS_DB' en IndexedDB
const db = new Dexie('GuadanasPOS_DB');

// Define la versión 3 del esquema y los índices de búsqueda rápida de cada tabla local
db.version(3).stores({
  usuarios: 'id, email, rol',                                                 // Tabla de miembros del equipo
  repuestos: 'id, codigo, nombre, categoria, updated_at, sincronizado',       // Inventario local de productos
  repuestos_eliminados: 'id',                                                 // Cola de IDs borrados localmente pendientes de eliminar en el servidor
  ventas: 'id, usuario_id, metodo_pago, estado, created_at, sincronizado',    // Cabeceras de ventas y pagos pendientes
  detalle_ventas: 'id, venta_id, repuesto_id, sincronizado',                  // Renglones de productos vendidos por cada venta
  gastos: 'id, usuario_id, categoria, created_at, sincronizado',              // Gastos operativos del local
  auditoria_logs: 'id, usuario_id, tabla_afectada, fecha_hora, sincronizado'  // Bitácora local de acciones realizadas
});

/**
 * Lee desde localStorage los datos de la sesión activa (token JWT y datos del usuario).
 * Devuelve el objeto parseado o null si no hay sesión iniciada.
 */
function getSession() {
  const raw = localStorage.getItem('sesion_guadanas');
  return raw ? JSON.parse(raw) : null;
}

/**
 * Registra un evento en la tabla local de auditoría cada vez que se crea, modifica o elimina algo.
 * Lo marca con 'sincronizado: 0' para que luego suba al servidor en PostgreSQL.
 */
async function registrarAuditoria(tabla, registroId, accion, anterior, nuevo) {
  const sesion = getSession();
  if (!sesion) return;

  await db.auditoria_logs.put({
    id: crypto.randomUUID(),            // Genera un identificador único universal (UUID v4)
    usuario_id: sesion.usuario.id,      // ID del usuario que ejecutó la acción
    tabla_afectada: tabla,              // Nombre de la tabla (ej. 'repuestos', 'ventas', 'gastos')
    registro_id: registroId,            // ID del registro afectado
    accion: accion,                     // Tipo de movimiento (ej. 'CREAR_REPUESTO', 'VENTA_REGISTRADA')
    detalle_anterior: anterior,         // Estado previo del dato (si aplica)
    detalle_nuevo: nuevo,               // Estado nuevo o resumen del movimiento
    fecha_hora: new Date().toISOString(),
    sincronizado: 0                     // 0 = Pendiente por subir al servidor; 1 = Ya respaldado en la nube
  });
}

/**
 * Borra por completo todas las tablas locales de IndexedDB.
 * Se utiliza al cerrar sesión, cambiar de cuenta o aceptar/salir de un equipo para no mezclar datos entre talleres.
 */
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

// Expone las funciones en el objeto global window para que app.js y sync.js puedan usarlas sin problemas
window.getSession = getSession;
window.registrarAuditoria = registrarAuditoria;
window.limpiarBaseLocalPorCambioCuenta = limpiarBaseLocalPorCambioCuenta;