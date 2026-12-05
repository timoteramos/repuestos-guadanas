/**
 * PROPÓSITO DEL ARCHIVO:
 * Controlador principal de la interfaz de usuario y lógica de negocio en el cliente (Frontend).
 * Gestiona:
 * 1. Registro del Service Worker y detección en tiempo real de conexión a internet (online/offline).
 * 2. Autenticación, registro público, invitaciones de equipo, salida de equipo y eliminación de cuenta.
 * 3. CRUD completo de inventario (crear, editar, eliminar, ajustar cantidad, compresión de fotos en Canvas y detección de códigos repetidos).
 * 4. Punto de venta (POS) con carrito, mano de obra de mecánico y acumulación/cobro parcial o total de pagos pendientes.
 * 5. Dashboard de inicio (KPIs diarios, tabla desplegable de ingresos, gráfica semanal y alertas de bajo stock).
 * 6. Exportación de reportes en Excel (.xlsx) y navegación táctil horizontal (swipe) entre pestañas.
 */

// --- RESPALDO DE FUNCIONES GLOBALES DE SESIÓN Y LIMPIEZA ---
if (typeof window.getSession !== 'function') {
  window.getSession = function () {
    const raw = localStorage.getItem('sesion_guadanas');
    return raw ? JSON.parse(raw) : null;
  };
}

if (typeof window.limpiarBaseLocalPorCambioCuenta !== 'function') {
  window.limpiarBaseLocalPorCambioCuenta = async function () {
    if (typeof db !== 'undefined') {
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
    localStorage.removeItem('ultima_sync');
  };
}

// --- VARIABLES DE ESTADO EN MEMORIA ---
let carrito = [];                         // Ítems añadidos a la venta actual
let filtroInventarioActual = 'todos';     // Filtro activo en Inventario ('todos', 'disponibles', 'agotados')
let tablaVentasActual = 'ventas';         // Sub-vista activa en historial ('ventas' o 'pendientes')
let fotoBase64Actual = null;              // Almacena temporalmente la imagen comprimida del repuesto
let productoExistenteDetectado = null;    // Guarda el repuesto si el usuario escribe un código ya existente
let clienteCobroSeleccionado = null;      // Datos del cliente seleccionado para cobrar una deuda pendiente

// Registra el Service Worker para habilitar el funcionamiento offline de la PWA
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(console.error);
}

/**
 * Actualiza la etiqueta visual superior ('En línea' en verde o 'Sin internet' en rojo).
 */
function actualizarEstadoRed() {
  const badge = document.getElementById('net-status');
  if (!badge) return;
  if (navigator.onLine) {
    badge.textContent = 'En línea';
    badge.className = 'badge online';
  } else {
    badge.textContent = 'Sin internet';
    badge.className = 'badge offline';
  }
}
window.addEventListener('online', actualizarEstadoRed);
window.addEventListener('offline', actualizarEstadoRed);

// Al cargar la página, verifica si ya existe una sesión guardada para entrar directo sin pedir login
window.addEventListener('DOMContentLoaded', async () => {
  actualizarEstadoRed();
  const sesion = getSession();
  if (sesion) {
    iniciarInterfaz(sesion);
    await renderizarTodo();
    if (navigator.onLine) sincronizarDatos();
  }
});

// =============================================================================
// SECCIÓN 1: UTILIDADES DE CONTRASEÑA, ERRORES Y REGLAS DE PAGOS PENDIENTES
// =============================================================================

/**
 * Alterna el tipo de un input entre 'password' (oculto) y 'text' (visible).
 */
function toggleVisibilidadPassword(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  if (input.type === 'password') {
    input.type = 'text';
    btn.textContent = 'Ocultar';
  } else {
    input.type = 'password';
    btn.textContent = 'Mostrar';
  }
}

/**
 * Valida en el navegador que la contraseña tenga al menos una letra y un número.
 */
function validarContrasenaCliente(pass) {
  const tieneLetra = /[A-Za-zÁÉÍÓÚáéíóúÑñ]/.test(pass);
  const tieneNumero = /[0-9]/.test(pass);
  if (!tieneLetra || !tieneNumero) {
    return 'Error en contraseña: debe tener números y mínimo una letra.';
  }
  return null;
}

/**
 * Muestra u oculta una caja de alerta roja con un mensaje de error específico.
 */
function mostrarErrorCaja(elementId, mensaje) {
  const el = document.getElementById(elementId);
  if (!el) return;
  if (mensaje) {
    el.textContent = mensaje;
    el.classList.remove('hidden');
  } else {
    el.textContent = '';
    el.classList.add('hidden');
  }
}

/**
 * Comprueba si el método de pago corresponde a una cuenta por cobrar (fiado).
 */
function esMetodoPagoPendiente(metodo) {
  return metodo === 'Pagos Pendientes' || metodo === 'Fiado';
}

/**
 * Determina si una venta tiene saldo pendiente activo por cobrar.
 */
function esVentaPendienteDePago(v) {
  return esMetodoPagoPendiente(v.metodo_pago) &&
    (v.estado === 'PAGO_PENDIENTE' || v.estado === 'FIADO_PENDIENTE') &&
    Number(v.total || 0) > 0;
}

// =============================================================================
// SECCIÓN 2: AUTENTICACIÓN, REGISTRO, INVITACIONES Y ELIMINACIÓN DE CUENTA
// =============================================================================

/**
 * Alterna entre la tarjeta de Iniciar Sesión y la tarjeta de Crear Cuenta Nueva.
 */
function mostrarFormularioRegistroPublico(mostrar) {
  mostrarErrorCaja('login-error', '');
  mostrarErrorCaja('reg-error', '');
  if (mostrar) {
    document.getElementById('box-login').classList.add('hidden');
    document.getElementById('box-register').classList.remove('hidden');
  } else {
    document.getElementById('box-register').classList.add('hidden');
    document.getElementById('box-login').classList.remove('hidden');
  }
}

/**
 * Envía los datos del formulario público para crear una nueva cuenta de Administrador.
 */
async function registrarCuentaNueva(e) {
  e.preventDefault();
  mostrarErrorCaja('reg-error', '');

  if (!navigator.onLine) {
    mostrarErrorCaja('reg-error', 'No hay conexión a internet. Conéctate para registrar tu cuenta por primera vez.');
    return;
  }

  const nombre = document.getElementById('reg-nombre').value.trim();
  const email = document.getElementById('reg-email').value.trim();
  const password = document.getElementById('reg-pass').value;

  const errorPass = validarContrasenaCliente(password);
  if (errorPass) {
    mostrarErrorCaja('reg-error', errorPass);
    return;
  }

  try {
    const res = await fetch(`${API_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nombre, email, password })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detalle = Array.isArray(data.detail)
        ? data.detail.map(d => d.msg).join(', ')
        : (data.detail || `Error del servidor (código ${res.status}) al crear la cuenta.`);
      throw new Error(detalle);
    }

    await limpiarBaseLocalPorCambioCuenta();
    localStorage.setItem('sesion_guadanas', JSON.stringify(data));
    iniciarInterfaz(data);
    await sincronizarDatos();
    await renderizarTodo();
  } catch (err) {
    mostrarErrorCaja('reg-error', `No se pudo crear la cuenta: ${err.message}`);
  }
}

/**
 * Autentica al usuario contra el servidor; si cambia de taller/negocio, limpia la BD local previa.
 */
async function iniciarSesion(e) {
  e.preventDefault();
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-pass').value;
  mostrarErrorCaja('login-error', '');

  try {
    const res = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || 'Correo o contraseña incorrectos.');

    const sesionPrevia = getSession();
    if (!sesionPrevia || sesionPrevia.usuario?.negocio_id !== data.usuario?.negocio_id) {
      await limpiarBaseLocalPorCambioCuenta();
    }

    localStorage.setItem('sesion_guadanas', JSON.stringify(data));
    iniciarInterfaz(data);
    await sincronizarDatos();
    await renderizarTodo();
  } catch (err) {
    mostrarErrorCaja('login-error', err.message);
  }
}

/**
 * Cierra la sesión actual, borra los datos locales y recarga la aplicación.
 */
async function cerrarSesion() {
  if (confirm('¿Seguro que deseas cerrar sesión?')) {
    await limpiarBaseLocalPorCambioCuenta();
    localStorage.removeItem('sesion_guadanas');
    location.reload();
  }
}

/**
 * Envía al servidor la respuesta (aceptar = true/false) ante una invitación de equipo pendiente.
 */
async function responderInvitacionEquipo(aceptar) {
  const sesion = getSession();
  if (!sesion) return;

  if (!navigator.onLine) {
    return alert('Necesitas conexión a internet para responder a la invitación.');
  }

  try {
    const res = await fetch(`${API_URL}/equipo/responder-invitacion?aceptar=${aceptar ? 'true' : 'false'}`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${sesion.access_token}`
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || 'No se pudo procesar la respuesta a la invitación.');
    }

    if (aceptar) {
      await limpiarBaseLocalPorCambioCuenta();
    }

    localStorage.setItem('sesion_guadanas', JSON.stringify({
      access_token: data.access_token,
      usuario: data.usuario
    }));

    alert(data.mensaje || (aceptar ? 'Te has unido al equipo.' : 'Invitación rechazada.'));
    iniciarInterfaz(getSession());
    await sincronizarDatos();
    await renderizarTodo();
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
}

/**
 * Permite a un usuario invitado abandonar el taller compartido y regresar a su propio espacio privado.
 */
async function salirDelEquipoInvitado() {
  const sesion = getSession();
  if (!sesion) return;

  if (!navigator.onLine) {
    return alert('Necesitas conexión a internet para salir del equipo y restaurar tus datos personales.');
  }

  const confirmar = confirm(
    '¿Deseas salir de la invitación del equipo?\n\nDejarás de ver los datos de este equipo y volverás a tu propia cuenta con toda la información que tenías antes de entrar.'
  );
  if (!confirmar) return;

  try {
    const res = await fetch(`${API_URL}/equipo/salir`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${sesion.access_token}`
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || 'No se pudo salir del equipo.');
    }

    await limpiarBaseLocalPorCambioCuenta();
    localStorage.setItem('sesion_guadanas', JSON.stringify({
      access_token: data.access_token,
      usuario: data.usuario
    }));

    alert(data.mensaje || 'Has salido del equipo. Tus datos anteriores fueron restaurados.');
    iniciarInterfaz(getSession());
    await sincronizarDatos();
    await renderizarTodo();
  } catch (err) {
    alert(`No se pudo salir del equipo: ${err.message}`);
  }
}

/**
 * Solicita doble confirmación y elimina permanentemente la cuenta del usuario en el servidor.
 */
async function eliminarMiCuenta() {
  const sesion = getSession();
  if (!sesion) return;

  if (!navigator.onLine) {
    return alert('Necesitas conexión a internet para eliminar tu cuenta del servidor.');
  }

  const confirmar1 = confirm(
    `¿Estás seguro de que quieres eliminar la cuenta "${sesion.usuario.nombre}" (${sesion.usuario.email})?\n\nSi hay otros administradores en el equipo, la información del negocio se conservará intacta.`
  );
  if (!confirmar1) return;

  const confirmar2 = confirm(
    'CONFIRMACIÓN FINAL: Esta acción eliminará tu cuenta de acceso de forma permanente. ¿Deseas continuar?'
  );
  if (!confirmar2) return;

  try {
    // Despierta el servidor en Render si estaba en reposo antes de enviar la petición
    await fetch(`${API_URL}/health`).catch(() => {});

    const res = await fetch(`${API_URL}/auth/eliminar-cuenta`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${sesion.access_token}`
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || `Error al eliminar la cuenta (código ${res.status}).`);
    }

    await limpiarBaseLocalPorCambioCuenta();
    localStorage.removeItem('sesion_guadanas');
    alert(data.mensaje || 'Tu cuenta ha sido eliminada.');
    location.reload();
  } catch (err) {
    alert(`No se pudo eliminar la cuenta: ${err.message}\n\nVerifica tu conexión a internet e inténtalo nuevamente.`);
  }
}

/**
 * Muestra u oculta banners de invitación, botón de salir del equipo y controles exclusivos de ADMIN.
 */
function actualizarBannerInvitacionYEquipo(sesion) {
  const u = sesion?.usuario || {};
  document.getElementById('user-info').textContent = `${u.nombre} (${u.rol})`;

  const bannerInv = document.getElementById('banner-invitacion');
  const textoInv = document.getElementById('texto-invitacion');
  if (bannerInv && textoInv) {
    if (u.invitacion_pendiente) {
      const rolTxt = u.invitacion_pendiente.rol === 'ADMIN' ? 'Administrador' : 'Vendedor';
      textoInv.innerHTML = `<strong>${u.invitacion_pendiente.remitente}</strong> te ha invitado a unirte a su equipo como <strong>${rolTxt}</strong>. Si aceptas, tus datos actuales quedarán guardados para cuando decidas salir. ¿Deseas unirte?`;
      bannerInv.classList.remove('hidden');
    } else {
      bannerInv.classList.add('hidden');
    }
  }

  const btnSalirEquipo = document.getElementById('btn-salir-equipo');
  if (btnSalirEquipo) {
    if (u.en_equipo_invitado) {
      btnSalirEquipo.classList.remove('hidden');
    } else {
      btnSalirEquipo.classList.add('hidden');
    }
  }

  const soloAdmin = document.querySelectorAll('.admin-only');
  soloAdmin.forEach(el => {
    if (u.rol === 'ADMIN') el.classList.remove('hidden');
    else el.classList.add('hidden');
  });
}

/**
 * Oculta el login, muestra la aplicación principal y personaliza el saludo inicial.
 */
function iniciarInterfaz(sesion) {
  document.getElementById('view-login').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');

  const saludoEl = document.getElementById('inicio-saludo');
  if (saludoEl) {
    saludoEl.textContent = `¡Bienvenido, ${sesion.usuario.nombre}!`;
  }

  actualizarBannerInvitacionYEquipo(sesion);
  cerrarFormularioProducto();
  toggleFormularioEmpleado(false);
}

/**
 * Cambia la pestaña visible y resalta el botón correspondiente en la barra de navegación inferior.
 */
function mostrarTab(tabId, btn) {
  document.querySelectorAll('.tab-content').forEach(t => t.classList.add('hidden'));
  document.getElementById(tabId).classList.remove('hidden');
  document.querySelectorAll('.bottom-nav button').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');

  if (tabId === 'tab-inventario') cerrarFormularioProducto();
  if (tabId === 'tab-admin') toggleFormularioEmpleado(false);
}

// =============================================================================
// SECCIÓN 3: VISTAS DESPLEGABLES Y FORMULARIO DE INVENTARIO + FOTOS
// =============================================================================

function abrirVistaVentasPendientes() {
  document.querySelectorAll('.tab-content').forEach(t => t.classList.add('hidden'));
  document.getElementById('tab-ventas-pendientes').classList.remove('hidden');
  cerrarBoxCobroPendiente();
  renderizarTablaVentasYPendientes();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function volverAInicio() {
  const btnInicio = document.getElementById('nav-inicio');
  mostrarTab('tab-inicio', btnInicio);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function toggleTablaIngresos() {
  const box = document.getElementById('box-tabla-ingresos');
  const btn = document.getElementById('btn-toggle-ingresos');
  if (!box || !btn) return;

  const abrir = box.classList.contains('hidden');
  if (abrir) {
    box.classList.remove('hidden');
    btn.textContent = 'Ocultar Ingresos';
  } else {
    box.classList.add('hidden');
    btn.textContent = 'Ingresos';
  }
}

function toggleFormularioEmpleado(forzar = null) {
  const card = document.getElementById('card-crear-empleado');
  const btn = document.getElementById('btn-toggle-empleado');
  if (!card || !btn) return;
  const esAdmin = getSession()?.usuario?.rol === 'ADMIN';
  if (!esAdmin) return;

  mostrarErrorCaja('usr-error', '');
  const abrir = forzar !== null ? forzar : card.classList.contains('hidden');
  if (abrir) {
    card.classList.remove('hidden');
    btn.classList.add('hidden');
  } else {
    card.classList.add('hidden');
    btn.classList.remove('hidden');
  }
}

function abrirNuevoProducto() {
  document.getElementById('form-producto').reset();
  document.getElementById('rep-edit-id').value = '';
  document.getElementById('titulo-form-producto').textContent = 'Registrar Producto';
  document.getElementById('btn-submit-producto').textContent = 'Guardar en Inventario';
  document.getElementById('rep-stock').placeholder = 'Cantidad';
  productoExistenteDetectado = null;
  document.getElementById('aviso-producto-existente').classList.add('hidden');
  limpiarFoto();

  document.getElementById('card-registro-producto').classList.remove('hidden');
  document.getElementById('btn-toggle-registro').classList.add('hidden');
}

function cerrarFormularioProducto() {
  const card = document.getElementById('card-registro-producto');
  const btn = document.getElementById('btn-toggle-registro');
  if (card) card.classList.add('hidden');
  if (btn && getSession()?.usuario?.rol === 'ADMIN') btn.classList.remove('hidden');
  const editEl = document.getElementById('rep-edit-id');
  if (editEl) editEl.value = '';
  productoExistenteDetectado = null;
  const aviso = document.getElementById('aviso-producto-existente');
  if (aviso) aviso.classList.add('hidden');
  limpiarFoto();
}

/**
 * Carga los datos de un repuesto existente en el formulario para modificarlo.
 */
async function editarProductoInventario(id) {
  const sesion = getSession();
  if (sesion.usuario.rol !== 'ADMIN') return;

  const p = await db.repuestos.get(id);
  if (!p) return;

  document.getElementById('rep-edit-id').value = p.id;
  document.getElementById('rep-codigo').value = p.codigo;
  document.getElementById('rep-nombre').value = p.nombre;
  document.getElementById('rep-marca').value = p.marca_compatible || '';
  document.getElementById('rep-compra').value = p.precio_compra || 0;
  document.getElementById('rep-venta').value = p.precio_venta || 0;
  document.getElementById('rep-stock').value = Math.max(0, p.stock_actual);

  document.getElementById('titulo-form-producto').textContent = 'Modificar Producto';
  document.getElementById('btn-submit-producto').textContent = 'Actualizar Producto';
  document.getElementById('aviso-producto-existente').classList.add('hidden');

  if (p.foto) {
    fotoBase64Actual = p.foto;
    document.getElementById('preview-foto-img').src = p.foto;
    document.getElementById('preview-foto-box').classList.remove('hidden');
  } else {
    limpiarFoto();
  }

  document.getElementById('card-registro-producto').classList.remove('hidden');
  document.getElementById('btn-toggle-registro').classList.add('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/**
 * Elimina un producto del inventario local y lo encola para eliminarlo también en PostgreSQL.
 */
async function eliminarProductoDefinitivo(id) {
  const sesion = getSession();
  if (sesion.usuario.rol !== 'ADMIN') return;

  const p = await db.repuestos.get(id);
  if (!p) return;

  if (!confirm(`¿Eliminar por completo "${p.nombre}" (${p.codigo}) del inventario? Esta acción no se puede deshacer.`)) {
    return;
  }

  await db.repuestos.delete(id);
  await db.repuestos_eliminados.put({ id });
  await registrarAuditoria('repuestos', id, 'ELIMINAR_PRODUCTO', null, {
    codigo: p.codigo,
    nombre: p.nombre
  });

  await renderizarTodo();
  sincronizarDatos();
}

/**
 * Busca en tiempo real si el código escrito ya existe para ofrecer sumar cantidad en vez de duplicar.
 */
async function verificarCodigoExistente() {
  if (document.getElementById('rep-edit-id').value) return;

  const codigo = document.getElementById('rep-codigo').value.trim().toUpperCase();
  const aviso = document.getElementById('aviso-producto-existente');
  const texto = document.getElementById('texto-producto-existente');

  if (!codigo) {
    productoExistenteDetectado = null;
    aviso.classList.add('hidden');
    return;
  }

  const encontrado = await db.repuestos.where('codigo').equals(codigo).first();
  if (encontrado && !encontrado.deleted_at) {
    productoExistenteDetectado = encontrado;
    texto.innerHTML = `Este código ya pertenece a <strong>${encontrado.nombre}</strong> (Cantidad actual: <strong>${Math.max(0, encontrado.stock_actual)}</strong>).`;
    aviso.classList.remove('hidden');
  } else {
    productoExistenteDetectado = null;
    aviso.classList.add('hidden');
  }
}

/**
 * Autocompleta los campos del formulario con los datos previos del producto detectado por código.
 */
function rellenarProductoExistente() {
  if (!productoExistenteDetectado) return;
  const p = productoExistenteDetectado;

  document.getElementById('rep-nombre').value = p.nombre || '';
  document.getElementById('rep-marca').value = p.marca_compatible || '';
  document.getElementById('rep-compra').value = p.precio_compra || 0;
  document.getElementById('rep-venta').value = p.precio_venta || 0;
  document.getElementById('rep-stock').value = '';
  document.getElementById('rep-stock').placeholder = `Cantidad nueva a sumar (actual: ${Math.max(0, p.stock_actual)})`;
  document.getElementById('rep-stock').focus();

  if (p.foto) {
    fotoBase64Actual = p.foto;
    document.getElementById('preview-foto-img').src = p.foto;
    document.getElementById('preview-foto-box').classList.remove('hidden');
  }
}

/**
 * Lee la foto seleccionada/tomada con cámara, la redimensiona a máximo 360px de ancho usando Canvas
 * y la comprime a JPEG (calidad 0.65) para que pese muy poco al sincronizar.
 */
function previsualizarFoto(event) {
  const archivo = event.target.files[0];
  if (!archivo) return;

  const lector = new FileReader();
  lector.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const maxAncho = 360;
      const escala = Math.min(1, maxAncho / img.width);
      canvas.width = img.width * escala;
      canvas.height = img.height * escala;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      fotoBase64Actual = canvas.toDataURL('image/jpeg', 0.65);
      document.getElementById('preview-foto-img').src = fotoBase64Actual;
      document.getElementById('preview-foto-box').classList.remove('hidden');
    };
    img.src = e.target.result;
  };
  lector.readAsDataURL(archivo);
}

function limpiarFoto() {
  fotoBase64Actual = null;
  const inputFoto = document.getElementById('rep-foto');
  if (inputFoto) inputFoto.value = '';
  const box = document.getElementById('preview-foto-box');
  if (box) box.classList.add('hidden');
}

function cambiarFiltroInventario(filtro, btn) {
  filtroInventarioActual = filtro;
  document.querySelectorAll('#tab-inventario .filtros-bar button').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderizarTodo();
}

/**
 * Guarda un repuesto nuevo, suma unidades a un reingreso o actualiza un producto editado.
 */
async function guardarRepuesto(e) {
  e.preventDefault();
  const sesion = getSession();
  if (sesion.usuario.rol !== 'ADMIN') return alert('Solo el Administrador puede modificar inventario.');

  const ahora = new Date().toISOString();
  const editId = document.getElementById('rep-edit-id').value;
  const codigo = document.getElementById('rep-codigo').value.trim().toUpperCase();
  const cantidadForm = Math.max(0, parseInt(document.getElementById('rep-stock').value) || 0);

  let id;
  let cantidadFinal;
  let accionLog;
  let fechaCreacion = ahora;

  if (editId) {
    const prev = await db.repuestos.get(editId);
    id = editId;
    cantidadFinal = cantidadForm;
    fechaCreacion = prev?.created_at || ahora;
    accionLog = 'MODIFICAR_PRODUCTO';
  } else {
    const existente = productoExistenteDetectado || await db.repuestos.where('codigo').equals(codigo).first();
    id = existente ? existente.id : crypto.randomUUID();
    cantidadFinal = existente ? Math.max(0, existente.stock_actual + cantidadForm) : cantidadForm;
    accionLog = existente ? 'REINGRESO_PRODUCTO' : 'CREAR_REPUESTO';
  }

  const repuestoFinal = {
    id,
    codigo,
    nombre: document.getElementById('rep-nombre').value.trim(),
    marca_compatible: document.getElementById('rep-marca').value.trim(),
    categoria: 'General',
    foto: fotoBase64Actual,
    precio_compra: parseFloat(document.getElementById('rep-compra').value) || 0,
    precio_venta: parseFloat(document.getElementById('rep-venta').value),
    stock_actual: Math.max(0, cantidadFinal),
    stock_minimo: 3,
    created_at: fechaCreacion,
    updated_at: ahora,
    updated_by: sesion.usuario.id,
    deleted_at: null,
    sincronizado: 0
  };

  await db.repuestos.put(repuestoFinal);
  await registrarAuditoria('repuestos', id, accionLog, null, {
    codigo: repuestoFinal.codigo,
    nombre: repuestoFinal.nombre,
    cantidad: repuestoFinal.stock_actual,
    venta: repuestoFinal.precio_venta
  });

  e.target.reset();
  cerrarFormularioProducto();
  await renderizarTodo();
  sincronizarDatos();
}

/**
 * Incrementa (+1) o decrementa (-1) rápidamente la cantidad disponible de un repuesto.
 */
async function ajustarStockRapido(id, delta) {
  const sesion = getSession();
  if (sesion.usuario.rol !== 'ADMIN') return;
  const rep = await db.repuestos.get(id);
  if (!rep) return;

  const cantidadAnterior = Math.max(0, rep.stock_actual);
  rep.stock_actual = Math.max(0, cantidadAnterior + delta);
  rep.updated_at = new Date().toISOString();
  if (delta > 0) rep.created_at = rep.updated_at;
  rep.updated_by = sesion.usuario.id;
  rep.sincronizado = 0;

  await db.repuestos.put(rep);
  await registrarAuditoria('repuestos', id, 'AJUSTE_CANTIDAD', { cantidad: cantidadAnterior }, { cantidad: rep.stock_actual, nombre: rep.nombre });
  await renderizarTodo();
  sincronizarDatos();
}

// =============================================================================
// SECCIÓN 4: REGISTRO DE GASTOS DEL LOCAL
// =============================================================================

async function guardarGasto(e) {
  e.preventDefault();
  const sesion = getSession();
  if (!sesion) return;

  const id = crypto.randomUUID();
  const ahora = new Date().toISOString();
  const nuevoGasto = {
    id,
    usuario_id: sesion.usuario.id,
    categoria: document.getElementById('gasto-categoria').value,
    descripcion: document.getElementById('gasto-descripcion').value.trim(),
    monto: parseFloat(document.getElementById('gasto-monto').value) || 0,
    metodo_pago: document.getElementById('gasto-metodo').value,
    created_at: ahora,
    updated_at: ahora,
    sincronizado: 0
  };

  await db.gastos.put(nuevoGasto);
  await registrarAuditoria('gastos', id, 'GASTO_REGISTRADO', null, {
    categoria: nuevoGasto.categoria,
    descripcion: nuevoGasto.descripcion,
    monto: nuevoGasto.monto,
    metodo: nuevoGasto.metodo_pago
  });

  e.target.reset();
  await renderizarTodo();
  alert('Gasto guardado correctamente.');
  sincronizarDatos();
}

// =============================================================================
// SECCIÓN 5: PUNTO DE VENTA (POS), MANO DE OBRA Y PAGOS PENDIENTES
// =============================================================================

/**
 * Añade un repuesto al carrito verificando que no supere la cantidad disponible en inventario.
 */
function agregarAlCarrito(rep) {
  if (rep.stock_actual <= 0) return alert('Sin cantidad disponible de este producto.');
  const existente = carrito.find(i => !i.esManoObra && i.repuesto.id === rep.id);
  if (existente) {
    if (existente.cantidad + 1 > rep.stock_actual) return alert('No hay más unidades disponibles.');
    existente.cantidad++;
  } else {
    carrito.push({ repuesto: rep, cantidad: 1, esManoObra: false });
  }
  renderizarCarrito();
}

/**
 * Añade un servicio de mano de obra del mecánico al carrito (no descuenta unidades del inventario).
 */
function agregarManoDeObraAlCarrito() {
  const descInput = document.getElementById('mo-descripcion');
  const precioInput = document.getElementById('mo-precio');
  const desc = (descInput?.value || '').trim() || 'Mano de obra mecánico';
  const precio = parseFloat(precioInput?.value || '0');

  if (!precio || precio <= 0) {
    return alert('Ingresa un valor válido para la mano de obra del mecánico.');
  }

  carrito.push({
    esManoObra: true,
    cantidad: 1,
    repuesto: {
      id: null,
      nombre: `Mano de obra: ${desc}`,
      precio_venta: precio
    }
  });

  if (descInput) descInput.value = '';
  if (precioInput) precioInput.value = '';
  renderizarCarrito();
}

function quitarDelCarrito(index) {
  carrito.splice(index, 1);
  renderizarCarrito();
}

/**
 * Dibuja los ítems seleccionados en el carrito y calcula el total a cobrar.
 */
function renderizarCarrito() {
  const cont = document.getElementById('carrito-lista');
  const totalEl = document.getElementById('carrito-total');
  cont.innerHTML = '';
  let total = 0;

  if (carrito.length === 0) {
    cont.innerHTML = '<p style="color:var(--muted);">Carrito vacío</p>';
    totalEl.textContent = '$0';
    return;
  }

  carrito.forEach((item, idx) => {
    const subtotal = item.repuesto.precio_venta * item.cantidad;
    total += subtotal;
    const etiquetaCant = item.esManoObra
      ? `$${item.repuesto.precio_venta.toLocaleString('es-CO')}`
      : `${item.cantidad} x $${item.repuesto.precio_venta.toLocaleString('es-CO')}`;
    cont.innerHTML += `
      <div class="item-row">
        <div>
          <strong>${item.repuesto.nombre}</strong> (${etiquetaCant})
        </div>
        <div>
          <strong>$${subtotal.toLocaleString('es-CO')}</strong>
          <button class="small danger" onclick="quitarDelCarrito(${idx})">X</button>
        </div>
      </div>`;
  });
  totalEl.textContent = `$${total.toLocaleString('es-CO')}`;
}

/**
 * Procesa la venta: descuenta stock, suma la deuda si el cliente ya tenía pagos pendientes,
 * o crea el registro de venta/deuda y dispara la sincronización.
 */
async function confirmarVenta() {
  if (carrito.length === 0) return alert('Agrega al menos un producto o mano de obra a la venta.');
  const sesion = getSession();
  const ahora = new Date().toISOString();
  const metodo = document.getElementById('venta-metodo').value;
  const clienteInput = document.getElementById('venta-cliente').value.trim();

  if ((esMetodoPagoPendiente(metodo) || metodo === 'Credito') && !clienteInput) {
    return alert('Escribe el nombre del cliente cuando la venta es Pagos Pendientes o Crédito.');
  }

  const cliente = clienteInput || 'Mostrador';
  const esPendiente = esMetodoPagoPendiente(metodo);

  let total = 0;
  const detalles = [];
  const itemsTexto = [];

  for (const item of carrito) {
    const subtotal = item.repuesto.precio_venta * item.cantidad;
    total += subtotal;
    itemsTexto.push(item.esManoObra ? `${item.repuesto.nombre} ($${subtotal.toLocaleString('es-CO')})` : `${item.cantidad}x ${item.repuesto.nombre}`);

    if (!item.esManoObra && item.repuesto.id) {
      detalles.push({
        id: crypto.randomUUID(),
        venta_id: null,
        repuesto_id: item.repuesto.id,
        cantidad: item.cantidad,
        precio_unitario: item.repuesto.precio_venta,
        subtotal,
        sincronizado: 0
      });

      // Descuenta inmediatamente del inventario local
      const repLocal = await db.repuestos.get(item.repuesto.id);
      if (repLocal) {
        repLocal.stock_actual = Math.max(0, repLocal.stock_actual - item.cantidad);
        repLocal.updated_at = ahora;
        await db.repuestos.put(repLocal);
      }
    }
  }

  // Si es Pagos Pendientes, verifica si ese cliente ya debe dinero para acumularlo en la misma cuenta
  if (esPendiente) {
    const todasVentas = await db.ventas.toArray();
    const deudaExistente = todasVentas.find(
      v => esVentaPendienteDePago(v) &&
      (v.cliente_nombre || '').trim().toLowerCase() === cliente.toLowerCase()
    );

    if (deudaExistente) {
      const saldoAnterior = Number(deudaExistente.total || 0);
      deudaExistente.total = saldoAnterior + total;
      deudaExistente.updated_at = ahora;
      deudaExistente.sincronizado = 0;
      await db.ventas.put(deudaExistente);

      if (detalles.length > 0) {
        detalles.forEach(d => { d.venta_id = deudaExistente.id; });
        await db.detalle_ventas.bulkPut(detalles);
      }

      await registrarAuditoria('ventas', deudaExistente.id, 'SUMA_PAGO_PENDIENTE', { saldo_anterior: saldoAnterior }, {
        cliente: deudaExistente.cliente_nombre,
        metodo: 'Pagos Pendientes',
        total: deudaExistente.total,
        items: itemsTexto
      });

      carrito = [];
      document.getElementById('venta-cliente').value = '';
      renderizarCarrito();
      await renderizarTodo();
      alert(`Se sumaron $${total.toLocaleString('es-CO')} a la deuda pendiente de ${deudaExistente.cliente_nombre}. Nuevo saldo pendiente: $${deudaExistente.total.toLocaleString('es-CO')}.`);
      sincronizarDatos();
      return;
    }
  }

  // Crea un nuevo registro de venta o primera deuda pendiente
  const ventaId = crypto.randomUUID();
  const estadoVenta = esPendiente ? 'PAGO_PENDIENTE' : 'COMPLETADA';

  detalles.forEach(d => { d.venta_id = ventaId; });

  const nuevaVenta = {
    id: ventaId,
    usuario_id: sesion.usuario.id,
    cliente_nombre: cliente,
    metodo_pago: metodo,
    total,
    estado: estadoVenta,
    created_at: ahora,
    updated_at: ahora,
    sincronizado: 0
  };

  await db.ventas.put(nuevaVenta);
  if (detalles.length > 0) {
    await db.detalle_ventas.bulkPut(detalles);
  }
  await registrarAuditoria('ventas', ventaId, esPendiente ? 'PAGO_PENDIENTE_REGISTRADO' : 'VENTA_REGISTRADA', null, {
    cliente,
    metodo,
    total,
    items: itemsTexto
  });

  carrito = [];
  document.getElementById('venta-cliente').value = '';
  renderizarCarrito();
  await renderizarTodo();
  alert(esPendiente
    ? 'Registrado en Pagos Pendientes (no se suma a las ventas del día hasta que el cliente pague).'
    : 'Venta guardada exitosamente.');
  sincronizarDatos();
}

// =============================================================================
// SECCIÓN 6: HISTORIAL DE VENTAS Y COBRO TOTAL O PARCIAL DE DEUDAS PENDIENTES
// =============================================================================

function cambiarTablaVentas(tipo, btn) {
  tablaVentasActual = tipo;
  cerrarBoxCobroPendiente();
  document.querySelectorAll('#tab-ventas-pendientes .filtros-bar button').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');

  const filtroFechaBox = document.getElementById('filtro-fecha-ventas-box');
  if (filtroFechaBox) {
    if (tipo === 'ventas') filtroFechaBox.classList.remove('hidden');
    else filtroFechaBox.classList.add('hidden');
  }
  renderizarTablaVentasYPendientes();
}

function limpiarFiltroFechaVentas() {
  const input = document.getElementById('filtro-fecha-ventas');
  if (input) input.value = '';
  renderizarTablaVentasYPendientes();
}

/**
 * Convierte una fecha ISO UTC a formato local YYYY-MM-DD respetando la zona horaria del dispositivo.
 */
function obtenerFechaLocalYYYYMMDD(isoString) {
  const d = new Date(isoString);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function abrirBoxCobroPendiente(clienteNombre, saldoTotal) {
  clienteCobroSeleccionado = { nombre: clienteNombre, saldo: saldoTotal };
  const box = document.getElementById('box-cobro-pendiente');
  const info = document.getElementById('cobro-cliente-info');
  const tipo = document.getElementById('cobro-tipo');
  const abonoInput = document.getElementById('cobro-monto-abono');

  if (!box || !info) return;
  info.innerHTML = `Cliente: <strong>${clienteNombre}</strong> • Saldo pendiente actual: <strong>$${Number(saldoTotal).toLocaleString('es-CO')}</strong>`;
  if (tipo) tipo.value = 'total';
  if (abonoInput) {
    abonoInput.value = '';
    abonoInput.max = saldoTotal;
  }
  actualizarVistaTipoCobro();
  box.classList.remove('hidden');
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function cerrarBoxCobroPendiente() {
  clienteCobroSeleccionado = null;
  const box = document.getElementById('box-cobro-pendiente');
  if (box) box.classList.add('hidden');
}

function actualizarVistaTipoCobro() {
  const tipo = document.getElementById('cobro-tipo')?.value || 'total';
  const boxParcial = document.getElementById('box-cobro-parcial');
  if (!boxParcial) return;
  if (tipo === 'parcial') {
    boxParcial.classList.remove('hidden');
  } else {
    boxParcial.classList.add('hidden');
  }
}

/**
 * Aplica un pago total o abono parcial sobre las deudas pendientes de un cliente
 * y registra el monto recibido hoy como ingreso real en caja.
 */
async function confirmarCobroPendiente() {
  if (!clienteCobroSeleccionado) return;
  const sesion = getSession();
  const ahora = new Date().toISOString();
  const tipo = document.getElementById('cobro-tipo')?.value || 'total';
  const saldoTotal = Number(clienteCobroSeleccionado.saldo || 0);

  let montoPagado = saldoTotal;
  if (tipo === 'parcial') {
    montoPagado = parseFloat(document.getElementById('cobro-monto-abono')?.value || '0');
    if (!montoPagado || montoPagado <= 0) {
      return alert('Escribe el valor que el cliente va a pagar.');
    }
    if (montoPagado > saldoTotal) {
      return alert(`El abono no puede ser mayor al saldo pendiente ($${saldoTotal.toLocaleString('es-CO')}).`);
    }
  }

  // Ordena las deudas del cliente de la más antigua a la más reciente para ir descontando el abono
  const todasVentas = await db.ventas.toArray();
  const deudasCliente = todasVentas
    .filter(v => esVentaPendienteDePago(v) && (v.cliente_nombre || '').trim().toLowerCase() === clienteCobroSeleccionado.nombre.trim().toLowerCase())
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

  let restantePorAplicar = montoPagado;
  for (const d of deudasCliente) {
    if (restantePorAplicar <= 0) break;
    const saldoFila = Number(d.total || 0);
    if (restantePorAplicar >= saldoFila) {
      restantePorAplicar -= saldoFila;
      d.total = 0;
      d.estado = 'COMPLETADA';
      d.updated_at = ahora;
      d.sincronizado = 0;
      await db.ventas.put(d);
    } else {
      d.total = saldoFila - restantePorAplicar;
      restantePorAplicar = 0;
      d.updated_at = ahora;
      d.sincronizado = 0;
      await db.ventas.put(d);
    }
  }

  const saldoRestante = Math.max(0, saldoTotal - montoPagado);

  // Crea un registro de ingreso real hoy por el dinero abonado/cobrado
  const ingresoId = crypto.randomUUID();
  const conceptoIngreso = saldoRestante === 0
    ? `${clienteCobroSeleccionado.nombre} (Pago total deuda pendiente)`
    : `${clienteCobroSeleccionado.nombre} (Abono deuda pendiente — Resta $${saldoRestante.toLocaleString('es-CO')})`;

  await db.ventas.put({
    id: ingresoId,
    usuario_id: sesion.usuario.id,
    cliente_nombre: conceptoIngreso,
    metodo_pago: 'Abono Fiado',
    total: montoPagado,
    estado: 'COMPLETADA',
    created_at: ahora,
    updated_at: ahora,
    sincronizado: 0
  });

  await registrarAuditoria('ventas', ingresoId, 'PAGO_PENDIENTE_COBRADO', null, {
    cliente: clienteCobroSeleccionado.nombre,
    total: montoPagado,
    metodo: saldoRestante === 0 ? 'Pago Total Fiado' : `Abono Fiado (Resta $${saldoRestante.toLocaleString('es-CO')})`
  });

  cerrarBoxCobroPendiente();
  await renderizarTodo();
  alert(saldoRestante === 0
    ? `Pago total de $${montoPagado.toLocaleString('es-CO')} registrado. La deuda quedó saldada.`
    : `Abono de $${montoPagado.toLocaleString('es-CO')} registrado en los ingresos de hoy. Saldo pendiente restante: $${saldoRestante.toLocaleString('es-CO')}.`);
  sincronizarDatos();
}

/**
 * Construye la tabla HTML de Registro de Ventas o la tabla agrupada de Pagos Pendientes.
 */
async function renderizarTablaVentasYPendientes() {
  const cont = document.getElementById('contenedor-tabla-ventas');
  if (!cont) return;

  const ventas = await db.ventas.orderBy('created_at').reverse().toArray();
  const detalles = await db.detalle_ventas.toArray();
  const repuestos = await db.repuestos.toArray();
  const logs = await db.auditoria_logs.toArray();

  const mapaRep = Object.fromEntries(repuestos.map(r => [r.id, r.nombre]));
  const detallesPorVenta = {};
  detalles.forEach(d => {
    if (!detallesPorVenta[d.venta_id]) detallesPorVenta[d.venta_id] = [];
    const nombreProd = mapaRep[d.repuesto_id] || 'Producto';
    detallesPorVenta[d.venta_id].push(`${d.cantidad}x ${nombreProd}`);
  });

  // Recupera descripciones de mano de obra desde auditoría si no están en detalle_ventas
  logs.forEach(l => {
    if (l.tabla_afectada === 'ventas' && l.detalle_nuevo && Array.isArray(l.detalle_nuevo.items)) {
      if (!detallesPorVenta[l.registro_id] || detallesPorVenta[l.registro_id].length === 0) {
        detallesPorVenta[l.registro_id] = l.detalle_nuevo.items;
      }
    }
  });

  if (tablaVentasActual === 'pendientes') {
    // Agrupa las deudas pendientes activas por cliente
    const deudasPorCliente = {};
    ventas.filter(v => esVentaPendienteDePago(v)).forEach(v => {
      const clave = (v.cliente_nombre || 'Cliente').trim().toLowerCase();
      if (!deudasPorCliente[clave]) {
        deudasPorCliente[clave] = {
          cliente_nombre: v.cliente_nombre.trim(),
          total: 0,
          ultimaFecha: v.created_at,
          items: []
        };
      }
      deudasPorCliente[clave].total += Number(v.total || 0);
      if (new Date(v.created_at) > new Date(deudasPorCliente[clave].ultimaFecha)) {
        deudasPorCliente[clave].ultimaFecha = v.created_at;
      }
      const its = detallesPorVenta[v.id] || [];
      deudasPorCliente[clave].items.push(...its);
    });

    const listaAgrupada = Object.values(deudasPorCliente).filter(c => c.total > 0);
    if (listaAgrupada.length === 0) {
      cont.innerHTML = '<p style="color:var(--muted);">No hay pagos pendientes por cobrar.</p>';
      return;
    }

    let html = `
      <table class="pos-table">
        <thead>
          <tr>
            <th>Cliente</th>
            <th>Detalle</th>
            <th>Deuda Total</th>
            <th>Acción</th>
          </tr>
        </thead>
        <tbody>`;

    listaAgrupada.forEach(c => {
      const fecha = new Date(c.ultimaFecha).toLocaleDateString('es-CO');
      const itemsTxt = c.items.length > 0 ? c.items.join(', ') : 'Cuenta pendiente';
      const nombreEscapado = c.cliente_nombre.replace(/'/g, "\\'");

      html += `
        <tr>
          <td><strong>${c.cliente_nombre}</strong><br><small style="color:var(--muted);">${fecha}</small></td>
          <td>${itemsTxt}</td>
          <td><strong style="color:var(--danger);">$${Number(c.total).toLocaleString('es-CO')}</strong></td>
          <td><button class="small" onclick="abrirBoxCobroPendiente('${nombreEscapado}', ${c.total})">Cobrar</button></td>
        </tr>`;
    });

    html += '</tbody></table>';
    cont.innerHTML = html;
  } else {
    // Muestra ventas efectivamente cobradas y abonos, filtrando por fecha si el usuario eligió una
    const fechaSeleccionada = document.getElementById('filtro-fecha-ventas')?.value || '';
    const ventasFiltradas = ventas.filter(v => {
      if (esMetodoPagoPendiente(v.metodo_pago)) return false;
      if (fechaSeleccionada && obtenerFechaLocalYYYYMMDD(v.created_at) !== fechaSeleccionada) return false;
      return true;
    });

    if (ventasFiltradas.length === 0) {
      cont.innerHTML = `<p style="color:var(--muted);">${fechaSeleccionada ? 'No hubo ventas registradas en la fecha seleccionada.' : 'No hay ventas registradas aún.'}</p>`;
      return;
    }

    let html = `
      <table class="pos-table">
        <thead>
          <tr>
            <th>Fecha</th>
            <th>Cliente / Detalle</th>
            <th>Pago</th>
            <th>Total</th>
          </tr>
        </thead>
        <tbody>`;

    ventasFiltradas.forEach(v => {
      const fecha = new Date(v.created_at).toLocaleString('es-CO', {
        day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
      });
      const itemsTxt = (detallesPorVenta[v.id] || []).join(', ') || (v.metodo_pago === 'Abono Fiado' ? 'Ingreso por abono/pago de deuda' : 'Venta');
      html += `
        <tr>
          <td>${fecha}</td>
          <td><strong>${v.cliente_nombre}</strong><br><small>${itemsTxt}</small></td>
          <td>${v.metodo_pago}</td>
          <td><strong>$${Number(v.total).toLocaleString('es-CO')}</strong></td>
        </tr>`;
    });

    html += '</tbody></table>';
    cont.innerHTML = html;
  }
}

// =============================================================================
// SECCIÓN 7: DASHBOARD DE INICIO (KPIs, TABLA INGRESOS, GRÁFICA Y STOCK BAJO)
// =============================================================================

async function renderizarDashboardInicio(repuestos) {
  const ventas = await db.ventas.toArray();
  const gastos = await db.gastos.toArray();
  const hoyStr = obtenerFechaLocalYYYYMMDD(new Date().toISOString());

  // Filtra solo dinero real ingresado (excluye ventas fiadas aún no cobradas)
  const ingresosReales = ventas.filter(v => !esMetodoPagoPendiente(v.metodo_pago));

  const ingresosHoyLista = ingresosReales.filter(v => obtenerFechaLocalYYYYMMDD(v.created_at) === hoyStr);
  const totalVendidoHoy = ingresosHoyLista.reduce((acc, v) => acc + Number(v.total || 0), 0);

  const totalHoyEl = document.getElementById('inicio-total-hoy');
  const cantHoyEl = document.getElementById('inicio-cantidad-ventas-hoy');
  if (totalHoyEl) totalHoyEl.textContent = `$${totalVendidoHoy.toLocaleString('es-CO')}`;
  if (cantHoyEl) cantHoyEl.textContent = `${ingresosHoyLista.length} ${ingresosHoyLista.length === 1 ? 'ingreso registrado' : 'ingresos registrados'} hoy`;

  const gastosHoy = gastos.filter(g => obtenerFechaLocalYYYYMMDD(g.created_at) === hoyStr);
  const totalGastosHoy = gastosHoy.reduce((acc, g) => acc + Number(g.monto || 0), 0);

  const gastosHoyEl = document.getElementById('inicio-gastos-hoy');
  const cantGastosHoyEl = document.getElementById('inicio-cantidad-gastos-hoy');
  if (gastosHoyEl) gastosHoyEl.textContent = `$${totalGastosHoy.toLocaleString('es-CO')}`;
  if (cantGastosHoyEl) cantGastosHoyEl.textContent = `${gastosHoy.length} ${gastosHoy.length === 1 ? 'gasto registrado' : 'gastos registrados'} hoy`;

  // Calcula ganancia neta real del día (Cobrado hoy - Gastos hoy)
  const ingresosNetosHoy = totalVendidoHoy - totalGastosHoy;
  const ingresosHoyEl = document.getElementById('inicio-ingresos-hoy');
  if (ingresosHoyEl) {
    const signo = ingresosNetosHoy < 0 ? '-' : '';
    ingresosHoyEl.textContent = `${signo}$${Math.abs(ingresosNetosHoy).toLocaleString('es-CO')}`;
    ingresosHoyEl.style.color = ingresosNetosHoy < 0 ? 'var(--danger)' : '#0284c7';
  }

  // Calcula el capital invertido en bodega (precio_compra * cantidad disponible)
  const costoTotalInv = repuestos.reduce((acc, r) => {
    const cant = Math.max(0, Number(r.stock_actual || 0));
    const costo = Number(r.precio_compra || 0);
    return acc + (cant * costo);
  }, 0);
  const unidadesTotalesInv = repuestos.reduce((acc, r) => acc + Math.max(0, Number(r.stock_actual || 0)), 0);

  const costoInvEl = document.getElementById('inicio-costo-inventario');
  const unidadesInvEl = document.getElementById('inicio-unidades-inventario');
  if (costoInvEl) costoInvEl.textContent = `$${costoTotalInv.toLocaleString('es-CO')}`;
  if (unidadesInvEl) unidadesInvEl.textContent = `${unidadesTotalesInv} unidades en inventario`;

  // Construye la tabla desplegable de ingresos netos agrupados por fecha
  const tablaIngresosCont = document.getElementById('contenedor-tabla-ingresos');
  if (tablaIngresosCont) {
    const resumenPorDia = {};

    ingresosReales.forEach(v => {
      const f = obtenerFechaLocalYYYYMMDD(v.created_at);
      if (!resumenPorDia[f]) resumenPorDia[f] = { ventas: 0, gastos: 0 };
      resumenPorDia[f].ventas += Number(v.total || 0);
    });

    gastos.forEach(g => {
      const f = obtenerFechaLocalYYYYMMDD(g.created_at);
      if (!resumenPorDia[f]) resumenPorDia[f] = { ventas: 0, gastos: 0 };
      resumenPorDia[f].gastos += Number(g.monto || 0);
    });

    const fechasOrdenadas = Object.keys(resumenPorDia).sort().reverse();
    if (fechasOrdenadas.length === 0) {
      tablaIngresosCont.innerHTML = '<p style="color:var(--muted); margin:0;">Aún no hay movimientos registrados.</p>';
    } else {
      let htmlIng = `
        <table class="pos-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Valor (Ingresos netos del día)</th>
            </tr>
          </thead>
          <tbody>`;

      fechasOrdenadas.forEach(fKey => {
        const [y, m, d] = fKey.split('-');
        const fechaFormateada = `${d}/${m}/${y}`;
        const neto = resumenPorDia[fKey].ventas - resumenPorDia[fKey].gastos;
        const color = neto < 0 ? 'var(--danger)' : 'var(--primary)';
        const signo = neto < 0 ? '-' : '';
        htmlIng += `
          <tr>
            <td><strong>${fechaFormateada}</strong></td>
            <td style="color:${color}; font-weight:bold;">${signo}$${Math.abs(neto).toLocaleString('es-CO')}</td>
          </tr>`;
      });

      htmlIng += '</tbody></table>';
      tablaIngresosCont.innerHTML = htmlIng;
    }
  }

  // Dibuja la gráfica de barras de los últimos 7 días con alturas proporcionales al día de mayor ganancia
  const graficaEl = document.getElementById('inicio-grafica-semana');
  if (graficaEl) {
    const diasSemana = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const ultimos7 = [];

    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = obtenerFechaLocalYYYYMMDD(d.toISOString());

      const cobradoDia = ingresosReales
        .filter(v => obtenerFechaLocalYYYYMMDD(v.created_at) === key)
        .reduce((acc, v) => acc + Number(v.total || 0), 0);

      const gastadoDia = gastos
        .filter(g => obtenerFechaLocalYYYYMMDD(g.created_at) === key)
        .reduce((acc, g) => acc + Number(g.monto || 0), 0);

      const netoDia = cobradoDia - gastadoDia;

      ultimos7.push({
        label: diasSemana[d.getDay()],
        neto: netoDia,
        esHoy: i === 0
      });
    }

    const maxValor = Math.max(...ultimos7.map(d => Math.max(0, d.neto)), 1);
    graficaEl.innerHTML = ultimos7.map(d => {
      const valorPositivo = Math.max(0, d.neto);
      const porcentajeAltura = Math.round((valorPositivo / maxValor) * 100);
      const absVal = Math.abs(d.neto);
      const signo = d.neto < 0 ? '-' : '';
      const textoCorto = absVal >= 1000 ? `${signo}$${Math.round(absVal / 1000)}k` : (d.neto !== 0 ? `${signo}$${absVal}` : '$0');
      const colorBarra = d.neto < 0 ? 'background: var(--danger);' : '';
      return `
        <div class="bar-col">
          <div class="bar-val" style="${d.neto < 0 ? 'color:var(--danger);' : ''}">${textoCorto}</div>
          <div class="bar-fill ${d.esHoy ? 'today' : ''}" style="height: ${Math.max(4, porcentajeAltura)}%; ${colorBarra}"></div>
          <div class="bar-day">${d.label}</div>
        </div>
      `;
    }).join('');
  }

  // Filtra y muestra alerta para productos con 3 unidades o menos
  const pocosEl = document.getElementById('inicio-pocos-productos');
  if (pocosEl) {
    const escasos = repuestos
      .filter(r => Math.max(0, r.stock_actual) <= 3)
      .sort((a, b) => a.stock_actual - b.stock_actual);

    if (escasos.length === 0) {
      pocosEl.innerHTML = '<p style="color:var(--primary); font-size:13.5px; margin:0;">Todos tus productos tienen buena cantidad disponible.</p>';
    } else {
      pocosEl.innerHTML = escasos.map(r => {
        const cant = Math.max(0, r.stock_actual);
        const etiqueta = cant === 0 ? 'Agotado (0)' : `Quedan ${cant}`;
        return `
          <div class="item-row">
            <div>
              <strong>[${r.codigo}] ${r.nombre}</strong><br>
              <small style="color:var(--muted);">${r.marca_compatible || 'Universal'}</small>
            </div>
            <span class="stock-low">${etiqueta}</span>
          </div>
        `;
      }).join('');
    }
  }
}

// =============================================================================
// SECCIÓN 8: EXPORTACIÓN A EXCEL (.XLSX) CON MÚLTIPLES HOJAS
// =============================================================================

async function exportarExcelCompleto() {
  if (typeof XLSX === 'undefined') {
    return alert('La librería de Excel aún está cargando. Verifica tu conexión la primera vez.');
  }

  const repuestos = await db.repuestos.toArray();
  const ventas = await db.ventas.orderBy('created_at').reverse().toArray();
  const detalles = await db.detalle_ventas.toArray();
  const gastos = await db.gastos.orderBy('created_at').reverse().toArray();
  const usuarios = await db.usuarios.toArray();

  const mapaUsuarios = Object.fromEntries(usuarios.map(u => [u.id, u.nombre]));
  const mapaRep = Object.fromEntries(repuestos.map(r => [r.id, r.nombre]));
  const detallesPorVenta = {};
  detalles.forEach(d => {
    if (!detallesPorVenta[d.venta_id]) detallesPorVenta[d.venta_id] = [];
    detallesPorVenta[d.venta_id].push(`${d.cantidad}x ${mapaRep[d.repuesto_id] || 'Producto'}`);
  });

  // Prepara las 4 hojas del libro de Excel: Inventario, Ventas, Pagos Pendientes y Gastos
  const hojaInventario = repuestos.map(r => ({
    'Código': r.codigo,
    'Producto': r.nombre,
    'Compatibilidad': r.marca_compatible || 'Universal',
    'Cantidad Actual': Math.max(0, r.stock_actual),
    'Precio Compra ($)': Number(r.precio_compra || 0),
    'Costo Total Bodega ($)': Math.max(0, r.stock_actual) * Number(r.precio_compra || 0),
    'Precio Venta ($)': Number(r.precio_venta || 0),
    'Valor Inventario Venta ($)': Math.max(0, r.stock_actual) * Number(r.precio_venta || 0),
    'Fecha Ingreso': new Date(r.created_at || r.updated_at).toLocaleString('es-CO')
  }));

  const hojaVentas = ventas
    .filter(v => !esMetodoPagoPendiente(v.metodo_pago))
    .map(v => ({
      'Fecha y Hora': new Date(v.created_at).toLocaleString('es-CO'),
      'Cliente': v.cliente_nombre,
      'Productos': (detallesPorVenta[v.id] || []).join(', '),
      'Medio de Pago': v.metodo_pago,
      'Estado': v.estado,
      'Total ($)': Number(v.total || 0),
      'Vendedor': mapaUsuarios[v.usuario_id] || 'Sistema'
    }));

  const hojaPendientes = ventas
    .filter(v => esVentaPendienteDePago(v))
    .map(f => ({
      'Fecha': new Date(f.created_at).toLocaleString('es-CO'),
      'Cliente': f.cliente_nombre,
      'Productos': (detallesPorVenta[f.id] || []).join(', '),
      'Saldo Pendiente ($)': Number(f.total || 0)
    }));

  const hojaGastos = gastos.map(g => ({
    'Fecha': new Date(g.created_at).toLocaleString('es-CO'),
    'Categoría': g.categoria,
    'Descripción': g.descripcion,
    'Método Pago': g.metodo_pago,
    'Monto ($)': Number(g.monto || 0)
  }));

  // Crea el libro de trabajo y descarga el archivo .xlsx en el dispositivo
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hojaInventario.length ? hojaInventario : [{ Mensaje: 'Sin datos' }]), 'Inventario');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hojaVentas.length ? hojaVentas : [{ Mensaje: 'Sin datos' }]), 'Ventas');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hojaPendientes.length ? hojaPendientes : [{ Mensaje: 'Sin datos' }]), 'Pagos Pendientes');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hojaGastos.length ? hojaGastos : [{ Mensaje: 'Sin datos' }]), 'Gastos');

  const fechaHoy = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `Reporte_Taller_Guadanas_${fechaHoy}.xlsx`);
}

// =============================================================================
// SECCIÓN 9: GESTIÓN DE EQUIPO, AUDITORÍA Y RENDERIZADO GENERAL
// =============================================================================

async function crearNuevoUsuario(e) {
  e.preventDefault();
  mostrarErrorCaja('usr-error', '');

  if (!navigator.onLine) {
    mostrarErrorCaja('usr-error', 'No hay conexión a internet. Necesitas conexión para enviar la invitación.');
    return;
  }

  const sesion = getSession();
  const nombre = document.getElementById('usr-nombre').value.trim();
  const email = document.getElementById('usr-email').value.trim();
  const password = document.getElementById('usr-pass').value;
  const rol = document.getElementById('usr-rol').value;

  if (password) {
    const errorPass = validarContrasenaCliente(password);
    if (errorPass) {
      mostrarErrorCaja('usr-error', errorPass);
      return;
    }
  }

  try {
    const res = await fetch(`${API_URL}/usuarios`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${sesion.access_token}`
      },
      body: JSON.stringify({ nombre, email, password, rol })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detalle = Array.isArray(data.detail)
        ? data.detail.map(d => d.msg).join(', ')
        : (data.detail || `Error del servidor (código ${res.status}) al enviar invitación.`);
      throw new Error(detalle);
    }

    alert(data.mensaje);
    e.target.reset();
    toggleFormularioEmpleado(false);
    await sincronizarDatos();
  } catch (err) {
    mostrarErrorCaja('usr-error', `No se pudo enviar invitación: ${err.message}`);
  }
}

/**
 * Convierte el objeto JSON de detalle de auditoría en un texto legible para el administrador.
 */
function formatearDetalleLog(accion, det) {
  if (!det) return '';
  if (typeof det === 'string') return det;

  if (accion === 'CREAR_REPUESTO' || accion === 'REINGRESO_PRODUCTO' || accion === 'MODIFICAR_PRODUCTO') {
    const cant = det.cantidad ?? det.stock ?? det.stock_actual ?? 0;
    const venta = det.venta ?? det.precio_venta ?? 0;
    return `${det.nombre || ''} (Cód: ${det.codigo || '-'}) • Cantidad: ${cant} • Venta: $${Number(venta).toLocaleString('es-CO')}`;
  }
  if (accion === 'ELIMINAR_PRODUCTO') {
    return `Eliminado: ${det.nombre || ''} (Cód: ${det.codigo || '-'})`;
  }
  if (accion === 'AJUSTE_CANTIDAD' || accion === 'AJUSTE_STOCK') {
    const cant = det.cantidad ?? det.stock ?? 0;
    return `${det.nombre || 'Producto'} • Nueva cantidad: ${cant}`;
  }
  if (
    accion === 'VENTA_REGISTRADA' ||
    accion === 'PAGO_PENDIENTE_REGISTRADO' ||
    accion === 'SUMA_PAGO_PENDIENTE' ||
    accion === 'PAGO_PENDIENTE_COBRADO' ||
    accion === 'FIADO_PAGADO'
  ) {
    const items = Array.isArray(det.items) ? det.items.join(', ') : '';
    const metodoTxt = esMetodoPagoPendiente(det.metodo) ? 'Pagos Pendientes' : (det.metodo || '');
    return `${items ? items + ' • ' : ''}Total: $${Number(det.total || 0).toLocaleString('es-CO')} (${metodoTxt}) • Cliente: ${det.cliente || 'Mostrador'}`;
  }
  if (accion === 'GASTO_REGISTRADO') {
    return `${det.categoria || ''}: ${det.descripcion || ''} • -$${Number(det.monto || 0).toLocaleString('es-CO')} (${det.metodo || ''})`;
  }
  return JSON.stringify(det);
}

/**
 * Función maestra que actualiza todas las listas, tablas, gráficas y contadores de la aplicación.
 */
async function renderizarTodo() {
  const sesion = getSession();
  if (!sesion) return;
  const esAdmin = sesion.usuario.rol === 'ADMIN';
  const filtroPos = (document.getElementById('buscador-repuestos')?.value || '').toLowerCase();
  const filtroInv = (document.getElementById('buscador-inventario')?.value || '').toLowerCase();

  const repuestos = await db.repuestos.filter(r => !r.deleted_at).toArray();

  // 0. Actualiza el Dashboard de Inicio
  await renderizarDashboardInicio(repuestos);

  // 1. Actualiza la lista de productos disponibles en Punto de Venta (POS)
  const disponiblesPOS = repuestos.filter(r =>
    r.stock_actual > 0 &&
    (
      r.nombre.toLowerCase().includes(filtroPos) ||
      r.codigo.toLowerCase().includes(filtroPos) ||
      (r.marca_compatible || '').toLowerCase().includes(filtroPos)
    )
  );

  const posLista = document.getElementById('pos-resultados');
  posLista.innerHTML = disponiblesPOS.length === 0 ? '<p style="color:var(--muted);">No hay productos disponibles con cantidad mayor a 0.</p>' : '';
  disponiblesPOS.forEach(r => {
    const cantClass = r.stock_actual <= r.stock_minimo ? 'stock-low' : '';
    const imgHtml = r.foto ? `<img src="${r.foto}" class="prod-thumb" alt="${r.nombre}">` : '';
    posLista.innerHTML += `
      <div class="item-row">
        <div class="item-info">
          ${imgHtml}
          <div class="item-details">
            <strong>${r.nombre}</strong> <small>(${r.codigo})</small><br>
            <small>${r.marca_compatible || 'Universal'} | Cantidad: <span class="${cantClass}">${r.stock_actual}</span></small>
          </div>
        </div>
        <div style="text-align:right; flex-shrink:0;">
          <div><strong>$${r.precio_venta.toLocaleString('es-CO')}</strong></div>
          <button class="small" onclick='agregarAlCarrito(${JSON.stringify({ id: r.id, nombre: r.nombre, precio_venta: r.precio_venta, stock_actual: r.stock_actual })})'>+ Agregar</button>
        </div>
      </div>`;
  });

  // 2. Actualiza las tablas de Ventas y Pagos Pendientes
  await renderizarTablaVentasYPendientes();

  // 3. Actualiza la lista de Inventario
  const invFiltrados = repuestos.filter(r => {
    const coincideTexto =
      r.nombre.toLowerCase().includes(filtroInv) ||
      r.codigo.toLowerCase().includes(filtroInv) ||
      (r.marca_compatible || '').toLowerCase().includes(filtroInv);
    if (!coincideTexto) return false;
    if (filtroInventarioActual === 'disponibles') return r.stock_actual > 0;
    if (filtroInventarioActual === 'agotados') return r.stock_actual <= 0;
    return true;
  });

  const invLista = document.getElementById('inventario-lista');
  invLista.innerHTML = invFiltrados.length === 0 ? '<p style="color:var(--muted);">No hay productos en esta vista.</p>' : '';
  invFiltrados.forEach(r => {
    const cantSegura = Math.max(0, r.stock_actual);
    const costoTotalFila = cantSegura * Number(r.precio_compra || 0);
    const fechaIngreso = new Date(r.created_at || r.updated_at).toLocaleDateString('es-CO');
    const imgHtml = r.foto ? `<img src="${r.foto}" class="prod-thumb" alt="${r.nombre}">` : '';
    const controlesAdmin = esAdmin ? `
      <div class="inv-qty-row">
        <button class="secondary" onclick="ajustarStockRapido('${r.id}', -1)">-1</button>
        <button onclick="ajustarStockRapido('${r.id}', 1)">+1</button>
      </div>
      <button class="warning" onclick="editarProductoInventario('${r.id}')">Editar</button>
      <button class="danger" onclick="eliminarProductoDefinitivo('${r.id}')">Eliminar</button>
    ` : '';

    invLista.innerHTML += `
      <div class="item-row">
        <div class="item-info">
          ${imgHtml}
          <div class="item-details">
            <strong>[${r.codigo}] ${r.nombre}</strong><br>
            <small>Compatibilidad: ${r.marca_compatible || 'N/A'}</small><br>
            <small>Venta: <strong>$${r.precio_venta.toLocaleString('es-CO')}</strong> ${esAdmin ? `| Costo: $${r.precio_compra.toLocaleString('es-CO')}` : ''}</small><br>
            ${esAdmin ? `<small style="color:#7c3aed; font-weight:600;">Costo total (${cantSegura} und): $${costoTotalFila.toLocaleString('es-CO')}</small><br>` : ''}
            <small class="${cantSegura <= r.stock_minimo ? 'stock-low' : ''}">Cantidad: ${cantSegura}</small><br>
            <small style="color:var(--muted);">Ingreso: ${fechaIngreso}</small>
          </div>
        </div>
        ${esAdmin ? `<div class="inv-actions-col">${controlesAdmin}</div>` : `<span class="${cantSegura <= r.stock_minimo ? 'stock-low' : ''}">Cant: ${cantSegura}</span>`}
      </div>`;
  });

  // 4. Actualiza la lista de Gastos del Local
  const gastos = await db.gastos.orderBy('created_at').reverse().toArray();
  const gastosLista = document.getElementById('gastos-lista');
  const totalGastosEl = document.getElementById('total-gastos-texto');
  let totalGastos = 0;

  if (gastosLista) {
    gastosLista.innerHTML = gastos.length === 0 ? '<p style="color:var(--muted);">No hay gastos registrados aún.</p>' : '';
    gastos.forEach(g => {
      totalGastos += Number(g.monto || 0);
      const fecha = new Date(g.created_at).toLocaleString('es-CO');
      gastosLista.innerHTML += `
        <div class="gasto-entry">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <strong>${g.categoria}</strong>
            <strong style="color:var(--danger);">-$${Number(g.monto).toLocaleString('es-CO')}</strong>
          </div>
          <div class="log-detalle">${g.descripcion} (${g.metodo_pago})</div>
          <small style="color:var(--muted);">${fecha} • ${g.sincronizado ? '☁️ Respaldado' : '📱 Pendiente subir'}</small>
        </div>`;
    });
  }
  if (totalGastosEl) totalGastosEl.textContent = `Total: $${totalGastos.toLocaleString('es-CO')}`;

  // 5. Actualiza la lista de Cuentas del Equipo y Auditoría (Solo ADMIN)
  if (esAdmin) {
    const usuarios = await db.usuarios.toArray();

    const listaUsuariosCont = document.getElementById('usuarios-equipo-lista');
    if (listaUsuariosCont) {
      listaUsuariosCont.innerHTML = usuarios.length === 0
        ? '<p style="color:var(--muted);">No hay usuarios cargados. Presiona Sincronizar.</p>'
        : usuarios.map(u => `
          <div class="item-row">
            <div>
              <strong>${u.nombre}</strong> <small>(${u.rol})</small><br>
              <small style="color:var(--muted);">${u.email || 'Sincronizado'}</small>
            </div>
            <span class="badge ${u.activo ? 'online' : 'offline'}">${u.activo ? 'Activo' : 'Inactivo'}</span>
          </div>
        `).join('');
    }

    const mapaUsuarios = Object.fromEntries(usuarios.map(u => [u.id, u.nombre]));
    const logs = await db.auditoria_logs.orderBy('fecha_hora').reverse().limit(50).toArray();
    const auditCont = document.getElementById('auditoria-lista');
    auditCont.innerHTML = logs.length === 0 ? '<p>Sin movimientos registrados.</p>' : '';

    logs.forEach(l => {
      const autor = mapaUsuarios[l.usuario_id] || sesion.usuario.nombre;
      const fecha = new Date(l.fecha_hora).toLocaleString('es-CO');
      const resumen = formatearDetalleLog(l.accion, l.detalle_nuevo);
      auditCont.innerHTML += `
        <div class="log-entry">
          <strong>${l.accion}</strong> — por <strong>${autor}</strong><br>
          <small>${fecha} ${l.sincronizado ? '☁️ Respaldado' : '📱 Pendiente subir'}</small>
          <div class="log-detalle">${resumen}</div>
        </div>`;
    });
  }
}

// =============================================================================
// SECCIÓN 10: NAVEGACIÓN TÁCTIL HORIZONTAL (SWIPE CON DEDO O RATÓN)
// =============================================================================

const ORDEN_TABS = [
  { tabId: 'tab-inicio', navId: 'nav-inicio' },
  { tabId: 'tab-ventas', navId: 'nav-ventas' },
  { tabId: 'tab-inventario', navId: 'nav-inventario' },
  { tabId: 'tab-gastos', navId: 'nav-gastos' },
  { tabId: 'tab-admin', navId: 'nav-admin' }
];

function obtenerIndiceTabActiva() {
  return ORDEN_TABS.findIndex(t => {
    const el = document.getElementById(t.tabId);
    return el && !el.classList.contains('hidden');
  });
}

function cambiarTabPorDireccion(direccion) {
  const actual = obtenerIndiceTabActiva();
  if (actual === -1) return;

  const siguiente = actual + direccion;
  if (siguiente < 0 || siguiente >= ORDEN_TABS.length) return;

  const destino = ORDEN_TABS[siguiente];
  const btnNav = document.getElementById(destino.navId);
  mostrarTab(destino.tabId, btnNav);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/**
 * Función autoejecutable (IIFE) que escucha deslizamientos horizontales (swipe) en pantallas táctiles,
 * arrastres con mouse y deslizamiento del dedo sobre la barra inferior para cambiar de pestaña.
 */
(function inicializarGestosHorizontales() {
  let inicioX = 0;
  let inicioY = 0;
  let gestoValido = false;

  // Ignora el gesto si empezó dentro de un campo de texto, botón o tabla desplazable horizontalmente
  const esElementoInteractivo = (target) => {
    if (!target) return false;
    return Boolean(
      target.closest('input, select, textarea, button, a, .table-responsive')
    );
  };

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || esElementoInteractivo(e.target)) {
      gestoValido = false;
      return;
    }
    inicioX = e.touches[0].clientX;
    inicioY = e.touches[0].clientY;
    gestoValido = true;
  }, { passive: true });

  document.addEventListener('touchend', (e) => {
    if (!gestoValido || e.changedTouches.length !== 1) return;
    gestoValido = false;

    const deltaX = e.changedTouches[0].clientX - inicioX;
    const deltaY = e.changedTouches[0].clientY - inicioY;

    // Cambia de pestaña solo si el movimiento horizontal supera 55px y es claramente más horizontal que vertical
    if (Math.abs(deltaX) > 55 && Math.abs(deltaX) > Math.abs(deltaY) * 1.4) {
      cambiarTabPorDireccion(deltaX < 0 ? 1 : -1);
    }
  }, { passive: true });

  // Soporte equivalente para arrastre con puntero en escritorio
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.button !== 0 || esElementoInteractivo(e.target)) {
      gestoValido = false;
      return;
    }
    inicioX = e.clientX;
    inicioY = e.clientY;
    gestoValido = true;
  });

  document.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch' || !gestoValido) return;
    gestoValido = false;

    const deltaX = e.clientX - inicioX;
    const deltaY = e.clientY - inicioY;

    if (Math.abs(deltaX) > 70 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5) {
      cambiarTabPorDireccion(deltaX < 0 ? 1 : -1);
    }
  });

  // Permite deslizar el dedo directamente por encima de los botones de la barra inferior
  const bottomNav = document.querySelector('.bottom-nav');
  if (bottomNav) {
    bottomNav.addEventListener('pointermove', (e) => {
      if (e.buttons !== 1 && e.pointerType !== 'touch') return;
      const elemBajoPuntero = document.elementFromPoint(e.clientX, e.clientY);
      const btn = elemBajoPuntero?.closest('.bottom-nav button');
      if (btn && !btn.classList.contains('active')) {
        btn.click();
      }
    });
  }
})();
// LÓGICA DEL SELECTOR CON CUADRITOS AZULES
function abrirSelectorMetodo() {
  const valorActual = document.getElementById("gasto-metodo").value;
  document.querySelectorAll("#modal-selector-metodo .custom-select-option").forEach((opcion) => {
    opcion.classList.toggle("seleccionado", opcion.dataset.valor === valorActual);
  });
  document.getElementById("modal-selector-metodo").classList.add("activo");
}

function elegirMetodoPago(elemento) {
  document.querySelectorAll("#modal-selector-metodo .custom-select-option").forEach((op) => {
    op.classList.remove("seleccionado");
  });
  elemento.classList.add("seleccionado");

  document.getElementById("gasto-metodo").value = elemento.dataset.valor;
  document.getElementById("texto-metodo-gasto").textContent = elemento.dataset.label;

  setTimeout(() => {
    document.getElementById("modal-selector-metodo").classList.remove("activo");
  }, 150);
}

function cerrarSelectorMetodo(event) {
  if (event.target.id === "modal-selector-metodo") {
    document.getElementById("modal-selector-metodo").classList.remove("activo");
  }
}