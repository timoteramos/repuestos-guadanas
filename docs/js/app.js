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
let carrito = [];
let filtroInventarioActual = 'todos';
let tablaVentasActual = 'ventas';
let fotoBase64Actual = null;
let productoExistenteDetectado = null;
let clienteCobroSeleccionado = null;
let paginaPOSActual = 1;
const PRODUCTOS_POR_PAGINA_POS = 8;
let ventaEnEdicion = null;
let cajaAcumuladaActualGlobal = 0;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(console.error);
}

// =============================================================================
// FORMATEO DE MONEDA CON PUNTOS DE MIL EN TIEMPO REAL (EJ. 5.000 / 50.000)
// =============================================================================

function formatearNumeroPuntos(valor) {
  const num = Number(valor) || 0;
  return num.toLocaleString('es-CO');
}

function obtenerNumeroDeInput(inputOrId) {
  const el = typeof inputOrId === 'string' ? document.getElementById(inputOrId) : inputOrId;
  if (!el) return 0;
  const soloDigitos = String(el.value || '').replace(/\D/g, '');
  return soloDigitos ? parseInt(soloDigitos, 10) : 0;
}

function formatearInputMoneda(input) {
  const soloDigitos = String(input.value || '').replace(/\D/g, '');
  if (!soloDigitos) {
    input.value = '';
    return;
  }
  const numero = parseInt(soloDigitos, 10);
  input.value = numero.toLocaleString('es-CO');
}

function establecerValorInputMoneda(inputId, valorNumerico) {
  const el = document.getElementById(inputId);
  if (!el) return;
  const num = Math.round(Number(valorNumerico) || 0);
  el.value = num > 0 ? num.toLocaleString('es-CO') : '';
}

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

window.addEventListener('DOMContentLoaded', async () => {
  actualizarEstadoRed();
  const sesion = getSession();
  if (sesion) {
    iniciarInterfaz(sesion);
    await renderizarTodo();
    if (navigator.onLine) sincronizarDatos(false);
  }
});

// =============================================================================
// SECCIÓN 1: UTILIDADES DE CONTRASEÑA, ERRORES Y REGLAS DE PAGOS PENDIENTES
// =============================================================================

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

function validarContrasenaCliente(pass) {
  const tieneLetra = /[A-Za-zÁÉÍÓÚáéíóúÑñ]/.test(pass);
  const tieneNumero = /[0-9]/.test(pass);
  if (!tieneLetra || !tieneNumero) {
    return 'Error en contraseña: debe tener números y mínimo una letra.';
  }
  return null;
}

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

function esMetodoPagoPendiente(metodo) {
  return metodo === 'Pagos Pendientes' || metodo === 'Fiado';
}

function esVentaPendienteDePago(v) {
  return esMetodoPagoPendiente(v.metodo_pago) &&
    (v.estado === 'PAGO_PENDIENTE' || v.estado === 'FIADO_PENDIENTE') &&
    Number(v.total || 0) > 0;
}

// =============================================================================
// SECCIÓN 2: AUTENTICACIÓN, REGISTRO, INVITACIONES Y ELIMINACIÓN DE CUENTA
// =============================================================================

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
    await sincronizarDatos(false);
    await renderizarTodo();
  } catch (err) {
    mostrarErrorCaja('reg-error', `No se pudo crear la cuenta: ${err.message}`);
  }
}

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
    await sincronizarDatos(false);
    await renderizarTodo();
  } catch (err) {
    mostrarErrorCaja('login-error', err.message);
  }
}

async function cerrarSesion() {
  if (confirm('¿Seguro que deseas cerrar sesión?')) {
    await limpiarBaseLocalPorCambioCuenta();
    localStorage.removeItem('sesion_guadanas');
    location.reload();
  }
}

async function responderInvitacionEquipo(aceptar) {
  const sesion = getSession();
  if (!sesion) return;

  if (!navigator.onLine) {
    return alert('Necesitas conexión a internet para responder a la invitación.');
  }

  try {
    const res = await fetch(`${API_URL}/equipo/responder-invitacion?aceptar=${aceptar ? 'true' : 'false'}`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${sesion.access_token}` }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || 'No se pudo procesar la respuesta a la invitación.');

    if (aceptar) {
      await limpiarBaseLocalPorCambioCuenta();
    }

    localStorage.setItem('sesion_guadanas', JSON.stringify({
      access_token: data.access_token,
      usuario: data.usuario
    }));

    alert(data.mensaje || (aceptar ? 'Te has unido al equipo.' : 'Invitación rechazada.'));
    iniciarInterfaz(getSession());
    await sincronizarDatos(false);
    await renderizarTodo();
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
}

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
      headers: { 'Authorization': `Bearer ${sesion.access_token}` }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || 'No se pudo salir del equipo.');

    await limpiarBaseLocalPorCambioCuenta();
    localStorage.setItem('sesion_guadanas', JSON.stringify({
      access_token: data.access_token,
      usuario: data.usuario
    }));

    alert(data.mensaje || 'Has salido del equipo. Tus datos anteriores fueron restaurados.');
    iniciarInterfaz(getSession());
    await sincronizarDatos(false);
    await renderizarTodo();
  } catch (err) {
    alert(`No se pudo salir del equipo: ${err.message}`);
  }
}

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
    await fetch(`${API_URL}/health`).catch(() => {});

    const res = await fetch(`${API_URL}/auth/eliminar-cuenta`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${sesion.access_token}`
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `Error al eliminar la cuenta (código ${res.status}).`);

    await limpiarBaseLocalPorCambioCuenta();
    localStorage.removeItem('sesion_guadanas');
    alert(data.mensaje || 'Tu cuenta ha sido eliminada.');
    location.reload();
  } catch (err) {
    alert(`No se pudo eliminar la cuenta: ${err.message}\n\nVerifica tu conexión a internet e inténtalo nuevamente.`);
  }
}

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
    if (u.en_equipo_invitado) btnSalirEquipo.classList.remove('hidden');
    else btnSalirEquipo.classList.add('hidden');
  }

  const soloAdmin = document.querySelectorAll('.admin-only');
  soloAdmin.forEach(el => {
    if (u.rol === 'ADMIN') el.classList.remove('hidden');
    else el.classList.add('hidden');
  });
}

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

function mostrarTab(tabId, btn) {
  document.querySelectorAll('.tab-content').forEach(t => t.classList.add('hidden'));
  document.getElementById(tabId).classList.remove('hidden');
  document.querySelectorAll('.bottom-nav button').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');

  if (tabId === 'tab-inventario') cerrarFormularioProducto();
  if (tabId === 'tab-admin') toggleFormularioEmpleado(false);
  if (tabId === 'tab-ventas') {
    const fechaRecibo = document.getElementById('recibo-fecha-actual');
    if (fechaRecibo) {
      fechaRecibo.textContent = new Date().toLocaleDateString('es-CO', {
        weekday: 'short', day: '2-digit', month: 'short', year: 'numeric'
      });
    }
  }
}

// =============================================================================
// SECCIÓN 3: INVENTARIO, CÁLCULO DE CAJA EN VIVO Y DESCUENTO AL COMPRAR
// =============================================================================

function abrirVistaVentasPendientes() {
  document.querySelectorAll('.tab-content').forEach(t => t.classList.add('hidden'));
  document.getElementById('tab-ventas-pendientes').classList.remove('hidden');
  cerrarBoxCobroPendiente();
  cerrarBoxEditarVenta();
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

/**
 * Muestra en tiempo real cuánto cuesta el lote completo (Precio Compra x Cantidad)
 * y cuánto dinero quedaría disponible en caja si se descuenta ese valor.
 */
function actualizarCalculoDescuentoCaja() {
  const check = document.getElementById('rep-descontar-caja');
  const box = document.getElementById('preview-calculo-caja');
  if (!check || !box) return;

  if (!check.checked) {
    box.classList.add('hidden');
    return;
  }

  const precioCompra = obtenerNumeroDeInput('rep-compra');
  const cantidad = Math.max(0, parseInt(document.getElementById('rep-stock')?.value || '0', 10) || 0);
  const totalCompra = precioCompra * cantidad;
  const saldoRestanteCaja = cajaAcumuladaActualGlobal - totalCompra;

  box.classList.remove('hidden');
  if (saldoRestanteCaja < 0) {
    box.classList.add('alerta-negativa');
  } else {
    box.classList.remove('alerta-negativa');
  }

  const signoCajaActual = cajaAcumuladaActualGlobal < 0 ? '-' : '';
  const signoRestante = saldoRestanteCaja < 0 ? '-' : '';

  box.innerHTML = `
    <div>• Valor total de esta compra (${cantidad} × $${formatearNumeroPuntos(precioCompra)}): <strong>$${formatearNumeroPuntos(totalCompra)}</strong></div>
    <div>• Dinero actual en caja: <strong>${signoCajaActual}$${formatearNumeroPuntos(Math.abs(cajaAcumuladaActualGlobal))}</strong></div>
    <div style="margin-top:4px; padding-top:4px; border-top:1px dashed currentColor;">
      • Dinero que quedará en la caja: <strong>${signoRestante}$${formatearNumeroPuntos(Math.abs(saldoRestanteCaja))}</strong>
    </div>
  `;
}

function abrirNuevoProducto() {
  document.getElementById('form-producto').reset();
  document.getElementById('rep-edit-id').value = '';
  document.getElementById('titulo-form-producto').textContent = 'Registrar Producto';
  document.getElementById('btn-submit-producto').textContent = 'Guardar en Inventario';
  document.getElementById('rep-stock').placeholder = 'Ej. 10';
  const checkCaja = document.getElementById('rep-descontar-caja');
  if (checkCaja) checkCaja.checked = false;
  actualizarCalculoDescuentoCaja();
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
  const boxCalc = document.getElementById('preview-calculo-caja');
  if (boxCalc) boxCalc.classList.add('hidden');
  limpiarFoto();
}

async function editarProductoInventario(id) {
  const sesion = getSession();
  if (sesion.usuario.rol !== 'ADMIN') return;

  const p = await db.repuestos.get(id);
  if (!p) return;

  document.getElementById('rep-edit-id').value = p.id;
  document.getElementById('rep-codigo').value = p.codigo;
  document.getElementById('rep-nombre').value = p.nombre;
  document.getElementById('rep-marca').value = p.marca_compatible || '';
  establecerValorInputMoneda('rep-compra', p.precio_compra || 0);
  establecerValorInputMoneda('rep-venta', p.precio_venta || 0);
  document.getElementById('rep-stock').value = Math.max(0, p.stock_actual);
  const checkCaja = document.getElementById('rep-descontar-caja');
  if (checkCaja) checkCaja.checked = false;
  actualizarCalculoDescuentoCaja();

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
  sincronizarDatos(false);
}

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

function rellenarProductoExistente() {
  if (!productoExistenteDetectado) return;
  const p = productoExistenteDetectado;

  document.getElementById('rep-nombre').value = p.nombre || '';
  document.getElementById('rep-marca').value = p.marca_compatible || '';
  establecerValorInputMoneda('rep-compra', p.precio_compra || 0);
  establecerValorInputMoneda('rep-venta', p.precio_venta || 0);
  document.getElementById('rep-stock').value = '';
  document.getElementById('rep-stock').placeholder = `Cantidad nueva a sumar (actual: ${Math.max(0, p.stock_actual)})`;
  document.getElementById('rep-stock').focus();
  actualizarCalculoDescuentoCaja();

  if (p.foto) {
    fotoBase64Actual = p.foto;
    document.getElementById('preview-foto-img').src = p.foto;
    document.getElementById('preview-foto-box').classList.remove('hidden');
  }
}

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

async function registrarSalidaCajaPorInventario(nombreProducto, cantidadComprada, precioCompra) {
  const sesion = getSession();
  if (!sesion) return;
  const montoTotal = Number(cantidadComprada || 0) * Number(precioCompra || 0);
  if (montoTotal <= 0) return;

  const ahora = new Date().toISOString();
  const gastoId = crypto.randomUUID();

  await db.gastos.put({
    id: gastoId,
    usuario_id: sesion.usuario.id,
    categoria: 'Compra Inventario',
    descripcion: `Compra inventario: ${cantidadComprada}x ${nombreProducto} ($${formatearNumeroPuntos(precioCompra)} c/u)`,
    monto: montoTotal,
    metodo_pago: 'Efectivo (Caja)',
    created_at: ahora,
    updated_at: ahora,
    sincronizado: 0
  });

  await registrarAuditoria('gastos', gastoId, 'GASTO_REGISTRADO', null, {
    categoria: 'Compra Inventario',
    descripcion: `Descuento caja por ${cantidadComprada}x ${nombreProducto}`,
    monto: montoTotal,
    metodo: 'Efectivo (Caja)'
  });
}

async function guardarRepuesto(e) {
  e.preventDefault();
  const sesion = getSession();
  if (sesion.usuario.rol !== 'ADMIN') return alert('Solo el Administrador puede modificar inventario.');

  const ahora = new Date().toISOString();
  const editId = document.getElementById('rep-edit-id').value;
  const codigo = document.getElementById('rep-codigo').value.trim().toUpperCase();
  const nombreProd = document.getElementById('rep-nombre').value.trim();
  const precioCompra = obtenerNumeroDeInput('rep-compra');
  const precioVenta = obtenerNumeroDeInput('rep-venta');
  const cantidadForm = Math.max(0, parseInt(document.getElementById('rep-stock').value) || 0);
  const descontarDeCaja = Boolean(document.getElementById('rep-descontar-caja')?.checked);

  let id;
  let cantidadFinal;
  let unidadesCompradasParaCaja = cantidadForm;
  let accionLog;
  let fechaCreacion = ahora;

  if (editId) {
    const prev = await db.repuestos.get(editId);
    id = editId;
    cantidadFinal = cantidadForm;
    unidadesCompradasParaCaja = Math.max(0, cantidadForm - Math.max(0, prev?.stock_actual || 0));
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
    nombre: nombreProd,
    marca_compatible: document.getElementById('rep-marca').value.trim(),
    categoria: 'General',
    foto: fotoBase64Actual,
    precio_compra: precioCompra,
    precio_venta: precioVenta,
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

  if (descontarDeCaja && unidadesCompradasParaCaja > 0 && precioCompra > 0) {
    await registrarSalidaCajaPorInventario(nombreProd, unidadesCompradasParaCaja, precioCompra);
  }

  e.target.reset();
  cerrarFormularioProducto();
  await renderizarTodo();
  sincronizarDatos(false);
}

async function ajustarStockRapido(id, delta) {
  const sesion = getSession();
  if (sesion.usuario.rol !== 'ADMIN') return;
  const rep = await db.repuestos.get(id);
  if (!rep) return;

  const cantidadAnterior = Math.max(0, rep.stock_actual);
  if (delta < 0 && cantidadAnterior === 0) return;

  let descontarCaja = false;
  if (delta > 0 && Number(rep.precio_compra || 0) > 0) {
    const costo = Number(rep.precio_compra || 0);
    const quedaEnCaja = cajaAcumuladaActualGlobal - costo;
    descontarCaja = confirm(
      `Vas a añadir +1 unidad de "${rep.nombre}".\n` +
      `• Costo unidad: $${formatearNumeroPuntos(costo)}\n` +
      `• Dinero actual en caja: $${formatearNumeroPuntos(cajaAcumuladaActualGlobal)}\n` +
      `• Quedará en caja si descuentas: $${formatearNumeroPuntos(quedaEnCaja)}\n\n` +
      `Presiona ACEPTAR para descontar de la caja, o CANCELAR para sumar sin descontar.`
    );
  }

  rep.stock_actual = Math.max(0, cantidadAnterior + delta);
  rep.updated_at = new Date().toISOString();
  if (delta > 0) rep.created_at = rep.updated_at;
  rep.updated_by = sesion.usuario.id;
  rep.sincronizado = 0;

  await db.repuestos.put(rep);
  await registrarAuditoria('repuestos', id, 'AJUSTE_CANTIDAD', { cantidad: cantidadAnterior }, { cantidad: rep.stock_actual, nombre: rep.nombre });

  if (descontarCaja) {
    await registrarSalidaCajaPorInventario(rep.nombre, delta, rep.precio_compra);
  }

  await renderizarTodo();
  sincronizarDatos(false);
}

// =============================================================================
// SECCIÓN 4: REGISTRO DE GASTOS DEL LOCAL
// =============================================================================

async function guardarGasto(e) {
  e.preventDefault();
  const sesion = getSession();
  if (!sesion) return;

  const montoNumerico = obtenerNumeroDeInput('gasto-monto');
  if (montoNumerico <= 0) {
    return alert('Ingresa un valor válido mayor a $0 para el gasto.');
  }

  const id = crypto.randomUUID();
  const ahora = new Date().toISOString();
  const nuevoGasto = {
    id,
    usuario_id: sesion.usuario.id,
    categoria: document.getElementById('gasto-categoria').value,
    descripcion: document.getElementById('gasto-descripcion').value.trim(),
    monto: montoNumerico,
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
  document.getElementById('gasto-metodo').value = 'Efectivo';
  const txtMetodo = document.getElementById('texto-metodo-gasto');
  if (txtMetodo) txtMetodo.textContent = 'Efectivo (Caja)';

  await renderizarTodo();
  alert('Gasto guardado correctamente.');
  sincronizarDatos(false);
}

// =============================================================================
// SECCIÓN 5: PUNTO DE VENTA (RECIBO DE VENTA + CATÁLOGO PAGINADO DE 8 EN 8)
// =============================================================================

function cambiarPaginaPOS(nuevaPagina) {
  paginaPOSActual = Math.max(1, nuevaPagina);
  renderizarTodo();
}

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

function agregarManoDeObraAlCarrito() {
  const descInput = document.getElementById('mo-descripcion');
  const precioInput = document.getElementById('mo-precio');
  const desc = (descInput?.value || '').trim() || 'Mano de obra mecánico';
  const precio = obtenerNumeroDeInput(precioInput);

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

function renderizarCarrito() {
  const cont = document.getElementById('carrito-lista');
  const totalEl = document.getElementById('carrito-total');
  const cantItemsEl = document.getElementById('recibo-cantidad-items');
  cont.innerHTML = '';
  let total = 0;
  let totalUnidades = 0;

  if (carrito.length === 0) {
    cont.innerHTML = '<p style="color:var(--muted); text-align:center; padding:12px 0; margin:0;">Aún no has agregado productos al recibo</p>';
    totalEl.textContent = '$0';
    if (cantItemsEl) cantItemsEl.textContent = '0';
    return;
  }

  carrito.forEach((item, idx) => {
    const subtotal = item.repuesto.precio_venta * item.cantidad;
    total += subtotal;
    totalUnidades += item.cantidad;
    const etiquetaCant = item.esManoObra
      ? `Servicio • $${formatearNumeroPuntos(item.repuesto.precio_venta)}`
      : `${item.cantidad} und × $${formatearNumeroPuntos(item.repuesto.precio_venta)}`;
    cont.innerHTML += `
      <div class="item-row" style="padding:8px 0;">
        <div style="flex:1; min-width:0;">
          <strong style="display:block; font-size:13.5px;">${item.repuesto.nombre}</strong>
          <small style="color:var(--muted);">${etiquetaCant}</small>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
          <strong>$${formatearNumeroPuntos(subtotal)}</strong>
          <button class="small danger" style="padding:4px 8px;" onclick="quitarDelCarrito(${idx})">X</button>
        </div>
      </div>`;
  });
  totalEl.textContent = `$${formatearNumeroPuntos(total)}`;
  if (cantItemsEl) cantItemsEl.textContent = String(totalUnidades);
}

async function confirmarVenta() {
  if (carrito.length === 0) return alert('Agrega al menos un producto o mano de obra al recibo.');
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
    itemsTexto.push(item.esManoObra ? `${item.repuesto.nombre} ($${formatearNumeroPuntos(subtotal)})` : `${item.cantidad}x ${item.repuesto.nombre}`);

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

      const repLocal = await db.repuestos.get(item.repuesto.id);
      if (repLocal) {
        repLocal.stock_actual = Math.max(0, repLocal.stock_actual - item.cantidad);
        repLocal.updated_at = ahora;
        await db.repuestos.put(repLocal);
      }
    }
  }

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
      alert(`Se sumaron $${formatearNumeroPuntos(total)} a la deuda pendiente de ${deudaExistente.cliente_nombre}. Nuevo saldo pendiente: $${formatearNumeroPuntos(deudaExistente.total)}.`);
      sincronizarDatos(false);
      return;
    }
  }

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
  sincronizarDatos(false);
}

// =============================================================================
// SECCIÓN 6: HISTORIAL DE VENTAS, EDICIÓN DE VENTAS (ADMIN) Y COBRO PENDIENTES
// =============================================================================

function cambiarTablaVentas(tipo, btn) {
  tablaVentasActual = tipo;
  cerrarBoxCobroPendiente();
  cerrarBoxEditarVenta();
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

function obtenerFechaLocalYYYYMMDD(isoString) {
  const d = new Date(isoString);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function abrirBoxEditarVenta(ventaId) {
  const sesion = getSession();
  if (sesion?.usuario?.rol !== 'ADMIN') return;

  const venta = await db.ventas.get(ventaId);
  if (!venta) return;

  const detalles = await db.detalle_ventas.where('venta_id').equals(ventaId).toArray();
  const repuestos = await db.repuestos.toArray();
  const mapaRep = Object.fromEntries(repuestos.map(r => [r.id, r]));

  ventaEnEdicion = {
    venta: { ...venta },
    detalles: detalles.map(d => ({
      ...d,
      cantidad_original: d.cantidad,
      nombre_repuesto: mapaRep[d.repuesto_id]?.nombre || 'Producto'
    }))
  };

  document.getElementById('edit-venta-id').value = venta.id;
  document.getElementById('edit-venta-cliente').value = venta.cliente_nombre || '';
  document.getElementById('edit-venta-metodo').value = venta.metodo_pago || 'Efectivo';

  const fechaOriginal = new Date(venta.created_at).toLocaleString('es-CO');
  document.getElementById('edit-venta-fecha-info').textContent =
    `Fecha original de registro: ${fechaOriginal} (Los ingresos netos de este día se recalcularán automáticamente)`;

  const itemsCont = document.getElementById('edit-venta-items-lista');
  const manualBox = document.getElementById('edit-venta-total-manual-box');

  if (ventaEnEdicion.detalles.length > 0) {
    manualBox.classList.add('hidden');
    itemsCont.innerHTML = ventaEnEdicion.detalles.map((d, idx) => `
      <div style="background:#ffffff; border:1px solid #cbd5e1; border-radius:8px; padding:8px; margin-bottom:6px;">
        <strong style="display:block; font-size:13px; margin-bottom:6px;">${d.nombre_repuesto}</strong>
        <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px;">
          <div>
            <small style="color:var(--muted);">Cantidad</small>
            <input type="number" min="0" value="${d.cantidad}" style="margin-bottom:0;"
              oninput="actualizarItemEdicionVenta(${idx}, 'cantidad', this.value)">
          </div>
          <div>
            <small style="color:var(--muted);">Precio Unitario ($)</small>
            <div class="money-input-wrapper" style="margin-bottom:0;">
              <span class="money-prefix">$</span>
              <input type="text" inputmode="numeric" value="${formatearNumeroPuntos(d.precio_unitario)}" style="margin-bottom:0;"
                oninput="formatearInputMoneda(this); actualizarItemEdicionVenta(${idx}, 'precio_unitario', this.value)">
            </div>
          </div>
        </div>
      </div>
    `).join('');
  } else {
    itemsCont.innerHTML = '';
    manualBox.classList.remove('hidden');
    establecerValorInputMoneda('edit-venta-total-manual', Number(venta.total || 0));
    const manualInput = document.getElementById('edit-venta-total-manual');
    manualInput.oninput = () => {
      formatearInputMoneda(manualInput);
      document.getElementById('edit-venta-total-preview').textContent =
        `$${formatearNumeroPuntos(obtenerNumeroDeInput(manualInput))}`;
    };
  }

  recalcularPreviewEdicionVenta();
  const box = document.getElementById('box-editar-venta');
  box.classList.remove('hidden');
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function actualizarItemEdicionVenta(idx, campo, valor) {
  if (!ventaEnEdicion || !ventaEnEdicion.detalles[idx]) return;
  if (campo === 'cantidad') {
    const num = parseInt(valor, 10) || 0;
    ventaEnEdicion.detalles[idx].cantidad = Math.max(0, num);
  } else {
    const soloDigitos = String(valor || '').replace(/\D/g, '');
    ventaEnEdicion.detalles[idx].precio_unitario = soloDigitos ? parseInt(soloDigitos, 10) : 0;
  }
  ventaEnEdicion.detalles[idx].subtotal =
    ventaEnEdicion.detalles[idx].cantidad * ventaEnEdicion.detalles[idx].precio_unitario;
  recalcularPreviewEdicionVenta();
}

function recalcularPreviewEdicionVenta() {
  if (!ventaEnEdicion) return;
  let total = 0;
  if (ventaEnEdicion.detalles.length > 0) {
    total = ventaEnEdicion.detalles.reduce((acc, d) => acc + Number(d.subtotal || 0), 0);
  } else {
    total = obtenerNumeroDeInput('edit-venta-total-manual');
  }
  document.getElementById('edit-venta-total-preview').textContent = `$${formatearNumeroPuntos(total)}`;
}

function cerrarBoxEditarVenta() {
  ventaEnEdicion = null;
  const box = document.getElementById('box-editar-venta');
  if (box) box.classList.add('hidden');
}

async function guardarEdicionVenta() {
  const sesion = getSession();
  if (sesion?.usuario?.rol !== 'ADMIN' || !ventaEnEdicion) return;

  const ahora = new Date().toISOString();
  const venta = await db.ventas.get(ventaEnEdicion.venta.id);
  if (!venta) return;

  const totalAnterior = Number(venta.total || 0);
  const nuevoCliente = document.getElementById('edit-venta-cliente').value.trim() || 'Mostrador';
  const nuevoMetodo = document.getElementById('edit-venta-metodo').value;
  let nuevoTotal = 0;

  if (ventaEnEdicion.detalles.length > 0) {
    for (const d of ventaEnEdicion.detalles) {
      const diferenciaCant = d.cantidad - d.cantidad_original;
      if (diferenciaCant !== 0 && d.repuesto_id) {
        const rep = await db.repuestos.get(d.repuesto_id);
        if (rep) {
          rep.stock_actual = Math.max(0, rep.stock_actual - diferenciaCant);
          rep.updated_at = ahora;
          rep.sincronizado = 0;
          await db.repuestos.put(rep);
        }
      }

      d.subtotal = d.cantidad * d.precio_unitario;
      nuevoTotal += d.subtotal;

      await db.detalle_ventas.put({
        id: d.id,
        venta_id: venta.id,
        repuesto_id: d.repuesto_id,
        cantidad: d.cantidad,
        precio_unitario: d.precio_unitario,
        subtotal: d.subtotal,
        sincronizado: 0
      });
    }
  } else {
    nuevoTotal = obtenerNumeroDeInput('edit-venta-total-manual');
  }

  venta.cliente_nombre = nuevoCliente;
  venta.metodo_pago = nuevoMetodo;
  venta.total = nuevoTotal;
  venta.updated_at = ahora;
  venta.sincronizado = 0;

  await db.ventas.put(venta);
  await registrarAuditoria('ventas', venta.id, 'VENTA_EDITADA', { total: totalAnterior }, {
    cliente: nuevoCliente,
    metodo: nuevoMetodo,
    total: nuevoTotal,
    items: ventaEnEdicion.detalles.map(d => `${d.cantidad}x ${d.nombre_repuesto}`)
  });

  cerrarBoxEditarVenta();
  await renderizarTodo();
  alert('Factura actualizada. Los ingresos netos de la fecha original y la caja acumulada han sido recalculados.');
  sincronizarDatos(false);
}

function abrirBoxCobroPendiente(clienteNombre, saldoTotal) {
  clienteCobroSeleccionado = { nombre: clienteNombre, saldo: saldoTotal };
  const box = document.getElementById('box-cobro-pendiente');
  const info = document.getElementById('cobro-cliente-info');
  const tipo = document.getElementById('cobro-tipo');
  const abonoInput = document.getElementById('cobro-monto-abono');

  if (!box || !info) return;
  info.innerHTML = `Cliente: <strong>${clienteNombre}</strong> • Saldo pendiente actual: <strong>$${formatearNumeroPuntos(saldoTotal)}</strong>`;
  if (tipo) tipo.value = 'total';
  if (abonoInput) abonoInput.value = '';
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
  if (tipo === 'parcial') boxParcial.classList.remove('hidden');
  else boxParcial.classList.add('hidden');
}

async function confirmarCobroPendiente() {
  if (!clienteCobroSeleccionado) return;
  const sesion = getSession();
  const ahora = new Date().toISOString();
  const tipo = document.getElementById('cobro-tipo')?.value || 'total';
  const saldoTotal = Number(clienteCobroSeleccionado.saldo || 0);

  let montoPagado = saldoTotal;
  if (tipo === 'parcial') {
    montoPagado = obtenerNumeroDeInput('cobro-monto-abono');
    if (!montoPagado || montoPagado <= 0) {
      return alert('Escribe el valor que el cliente va a pagar.');
    }
    if (montoPagado > saldoTotal) {
      return alert(`El abono no puede ser mayor al saldo pendiente ($${formatearNumeroPuntos(saldoTotal)}).`);
    }
  }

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

  const ingresoId = crypto.randomUUID();
  const conceptoIngreso = saldoRestante === 0
    ? `${clienteCobroSeleccionado.nombre} (Pago total deuda pendiente)`
    : `${clienteCobroSeleccionado.nombre} (Abono deuda pendiente — Resta $${formatearNumeroPuntos(saldoRestante)})`;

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
    metodo: saldoRestante === 0 ? 'Pago Total Fiado' : `Abono Fiado (Resta $${formatearNumeroPuntos(saldoRestante)})`
  });

  cerrarBoxCobroPendiente();
  await renderizarTodo();
  alert(saldoRestante === 0
    ? `Pago total de $${formatearNumeroPuntos(montoPagado)} registrado. La deuda quedó saldada.`
    : `Abono de $${formatearNumeroPuntos(montoPagado)} registrado en los ingresos de hoy. Saldo pendiente restante: $${formatearNumeroPuntos(saldoRestante)}.`);
  sincronizarDatos(false);
}

async function renderizarTablaVentasYPendientes() {
  const cont = document.getElementById('contenedor-tabla-ventas');
  if (!cont) return;

  const esAdmin = getSession()?.usuario?.rol === 'ADMIN';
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

  logs.forEach(l => {
    if (l.tabla_afectada === 'ventas' && l.detalle_nuevo && Array.isArray(l.detalle_nuevo.items)) {
      if (!detallesPorVenta[l.registro_id] || detallesPorVenta[l.registro_id].length === 0) {
        detallesPorVenta[l.registro_id] = l.detalle_nuevo.items;
      }
    }
  });

  if (tablaVentasActual === 'pendientes') {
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
          <td><strong style="color:var(--danger);">$${formatearNumeroPuntos(c.total)}</strong></td>
          <td><button class="small" onclick="abrirBoxCobroPendiente('${nombreEscapado}', ${c.total})">Cobrar</button></td>
        </tr>`;
    });

    html += '</tbody></table>';
    cont.innerHTML = html;
  } else {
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
            ${esAdmin ? '<th>Editar</th>' : ''}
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
          <td><strong>$${formatearNumeroPuntos(v.total)}</strong></td>
          ${esAdmin ? `<td><button class="small warning" onclick="abrirBoxEditarVenta('${v.id}')">Editar</button></td>` : ''}
        </tr>`;
    });

    html += '</tbody></table>';
    cont.innerHTML = html;
  }
}

// =============================================================================
// SECCIÓN 7: DASHBOARD DE INICIO
// =============================================================================

async function renderizarDashboardInicio(repuestos) {
  const ventas = await db.ventas.toArray();
  const gastos = await db.gastos.toArray();
  const ahoraDate = new Date();
  const hoyStr = obtenerFechaLocalYYYYMMDD(ahoraDate.toISOString());
  const mesActualPrefix = hoyStr.slice(0, 7);

  const ingresosReales = ventas.filter(v => !esMetodoPagoPendiente(v.metodo_pago));

  // 1. DINERO DISPONIBLE EN CAJA (ACUMULADO HISTÓRICO CONTINUO)
  const totalIngresosHistorico = ingresosReales.reduce((acc, v) => acc + Number(v.total || 0), 0);
  const totalGastosHistorico = gastos.reduce((acc, g) => acc + Number(g.monto || 0), 0);
  cajaAcumuladaActualGlobal = totalIngresosHistorico - totalGastosHistorico;

  const cajaEl = document.getElementById('inicio-caja-acumulada');
  if (cajaEl) {
    const signo = cajaAcumuladaActualGlobal < 0 ? '-' : '';
    cajaEl.textContent = `${signo}$${formatearNumeroPuntos(Math.abs(cajaAcumuladaActualGlobal))}`;
    cajaEl.style.color = cajaAcumuladaActualGlobal < 0 ? 'var(--danger)' : '#059669';
  }

  // Actualiza también la vista previa del formulario si está abierto
  actualizarCalculoDescuentoCaja();

  // 2. INGRESO NETO DE TODO EL MES ACTUAL
  const ingresosMes = ingresosReales
    .filter(v => obtenerFechaLocalYYYYMMDD(v.created_at).startsWith(mesActualPrefix))
    .reduce((acc, v) => acc + Number(v.total || 0), 0);
  const gastosMes = gastos
    .filter(g => obtenerFechaLocalYYYYMMDD(g.created_at).startsWith(mesActualPrefix))
    .reduce((acc, g) => acc + Number(g.monto || 0), 0);
  const ingresoNetoMes = ingresosMes - gastosMes;

  const netoMesEl = document.getElementById('inicio-ingreso-neto-mes');
  const nombreMesEl = document.getElementById('inicio-nombre-mes');
  if (netoMesEl) {
    const signoMes = ingresoNetoMes < 0 ? '-' : '';
    netoMesEl.textContent = `${signoMes}$${formatearNumeroPuntos(Math.abs(ingresoNetoMes))}`;
    netoMesEl.style.color = ingresoNetoMes < 0 ? 'var(--danger)' : '#2563eb';
  }
  if (nombreMesEl) {
    const nombreMes = ahoraDate.toLocaleDateString('es-CO', { month: 'long', year: 'numeric' });
    nombreMesEl.textContent = `Ganancia neta acumulada de ${nombreMes}`;
  }

  // 3. MÉTRICAS DEL DÍA ACTUAL
  const ingresosHoyLista = ingresosReales.filter(v => obtenerFechaLocalYYYYMMDD(v.created_at) === hoyStr);
  const totalVendidoHoy = ingresosHoyLista.reduce((acc, v) => acc + Number(v.total || 0), 0);

  const totalHoyEl = document.getElementById('inicio-total-hoy');
  const cantHoyEl = document.getElementById('inicio-cantidad-ventas-hoy');
  if (totalHoyEl) totalHoyEl.textContent = `$${formatearNumeroPuntos(totalVendidoHoy)}`;
  if (cantHoyEl) cantHoyEl.textContent = `${ingresosHoyLista.length} ${ingresosHoyLista.length === 1 ? 'ingreso registrado' : 'ingresos registrados'} hoy`;

  const gastosHoy = gastos.filter(g => obtenerFechaLocalYYYYMMDD(g.created_at) === hoyStr);
  const totalGastosHoy = gastosHoy.reduce((acc, g) => acc + Number(g.monto || 0), 0);

  const gastosHoyEl = document.getElementById('inicio-gastos-hoy');
  const cantGastosHoyEl = document.getElementById('inicio-cantidad-gastos-hoy');
  if (gastosHoyEl) gastosHoyEl.textContent = `$${formatearNumeroPuntos(totalGastosHoy)}`;
  if (cantGastosHoyEl) cantGastosHoyEl.textContent = `${gastosHoy.length} ${gastosHoy.length === 1 ? 'gasto registrado' : 'gastos registrados'} hoy`;

  const ingresosNetosHoy = totalVendidoHoy - totalGastosHoy;
  const ingresosHoyEl = document.getElementById('inicio-ingresos-hoy');
  if (ingresosHoyEl) {
    const signo = ingresosNetosHoy < 0 ? '-' : '';
    ingresosHoyEl.textContent = `${signo}$${formatearNumeroPuntos(Math.abs(ingresosNetosHoy))}`;
    ingresosHoyEl.style.color = ingresosNetosHoy < 0 ? 'var(--danger)' : '#0284c7';
  }

  // 4. COSTO TOTAL DEL INVENTARIO ACTUAL
  const costoTotalInv = repuestos.reduce((acc, r) => {
    const cant = Math.max(0, Number(r.stock_actual || 0));
    const costo = Number(r.precio_compra || 0);
    return acc + (cant * costo);
  }, 0);
  const unidadesTotalesInv = repuestos.reduce((acc, r) => acc + Math.max(0, Number(r.stock_actual || 0)), 0);

  const costoInvEl = document.getElementById('inicio-costo-inventario');
  const unidadesInvEl = document.getElementById('inicio-unidades-inventario');
  if (costoInvEl) costoInvEl.textContent = `$${formatearNumeroPuntos(costoTotalInv)}`;
  if (unidadesInvEl) unidadesInvEl.textContent = `${unidadesTotalesInv} unidades en inventario`;

  // 5. TABLA DESPLEGABLE DE INGRESOS NETOS POR FECHA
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
            <td style="color:${color}; font-weight:bold;">${signo}$${formatearNumeroPuntos(Math.abs(neto))}</td>
          </tr>`;
      });

      htmlIng += '</tbody></table>';
      tablaIngresosCont.innerHTML = htmlIng;
    }
  }

  // 6. GRÁFICA DE BARRAS SEMANAL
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

  // 7. ALERTA DE POCAS UNIDADES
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
// SECCIÓN 8: EXPORTACIÓN E IMPORTACIÓN DE EXCEL (.XLSX)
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

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hojaInventario.length ? hojaInventario : [{ Mensaje: 'Sin datos' }]), 'Inventario');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hojaVentas.length ? hojaVentas : [{ Mensaje: 'Sin datos' }]), 'Ventas');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hojaPendientes.length ? hojaPendientes : [{ Mensaje: 'Sin datos' }]), 'Pagos Pendientes');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hojaGastos.length ? hojaGastos : [{ Mensaje: 'Sin datos' }]), 'Gastos');

  const fechaHoy = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `Reporte_Taller_Guadanas_${fechaHoy}.xlsx`);
}

async function importarExcelCompleto(event) {
  const archivo = event.target.files[0];
  event.target.value = '';
  if (!archivo) return;

  if (typeof XLSX === 'undefined') {
    return alert('La librería de Excel aún está cargando. Inténtalo de nuevo.');
  }

  const sesion = getSession();
  if (sesion?.usuario?.rol !== 'ADMIN') {
    return alert('Solo el Administrador puede importar información desde Excel.');
  }

  try {
    const buffer = await archivo.arrayBuffer();
    const wb = XLSX.read(buffer, { type: 'array' });
    const ahora = new Date().toISOString();

    const nombreHojaInv = wb.SheetNames.find(n => n.toLowerCase().includes('inventario')) || wb.SheetNames[0];
    const filasInv = XLSX.utils.sheet_to_json(wb.Sheets[nombreHojaInv] || {});

    let productosInsertados = 0;
    const todosRepuestos = await db.repuestos.toArray();
    const mapaPorCodigo = Object.fromEntries(todosRepuestos.map(r => [r.codigo.toUpperCase(), r]));

    for (const fila of filasInv) {
      const codigoRaw = fila['Código'] ?? fila['Codigo'] ?? fila['codigo'] ?? '';
      const nombreRaw = fila['Producto'] ?? fila['Nombre'] ?? fila['producto'] ?? fila['nombre'] ?? '';
      if (!codigoRaw && !nombreRaw) continue;

      const codigo = String(codigoRaw || `IMP-${Math.floor(1000 + Math.random() * 9000)}`).trim().toUpperCase();
      const nombre = String(nombreRaw || codigo).trim();
      const compat = String(fila['Compatibilidad'] ?? fila['Marca'] ?? fila['marca_compatible'] ?? 'Universal').trim();
      const cantidad = Math.max(0, parseInt(fila['Cantidad Actual'] ?? fila['Cantidad'] ?? fila['stock_actual'] ?? 0) || 0);
      const compra = parseFloat(fila['Precio Compra ($)'] ?? fila['Precio Compra'] ?? fila['Costo'] ?? fila['precio_compra'] ?? 0) || 0;
      const venta = parseFloat(fila['Precio Venta ($)'] ?? fila['Precio Venta'] ?? fila['Venta'] ?? fila['precio_venta'] ?? 0) || 0;

      const existente = mapaPorCodigo[codigo];
      const id = existente ? existente.id : crypto.randomUUID();

      await db.repuestos.put({
        id,
        codigo,
        nombre,
        marca_compatible: compat,
        categoria: 'General',
        foto: existente?.foto || null,
        precio_compra: compra,
        precio_venta: venta,
        stock_actual: existente ? Math.max(0, existente.stock_actual + cantidad) : cantidad,
        stock_minimo: 3,
        created_at: existente?.created_at || ahora,
        updated_at: ahora,
        updated_by: sesion.usuario.id,
        deleted_at: null,
        sincronizado: 0
      });
      productosInsertados++;
    }

    let gastosInsertados = 0;
    const nombreHojaGastos = wb.SheetNames.find(n => n.toLowerCase().includes('gastos'));
    if (nombreHojaGastos) {
      const filasGastos = XLSX.utils.sheet_to_json(wb.Sheets[nombreHojaGastos] || {});
      for (const fg of filasGastos) {
        const desc = fg['Descripción'] ?? fg['Descripcion'] ?? fg['descripcion'];
        const monto = parseFloat(fg['Monto ($)'] ?? fg['Monto'] ?? fg['monto'] ?? 0) || 0;
        if (!desc || monto <= 0) continue;

        await db.gastos.put({
          id: crypto.randomUUID(),
          usuario_id: sesion.usuario.id,
          categoria: String(fg['Categoría'] ?? fg['Categoria'] ?? 'Otros').trim(),
          descripcion: String(desc).trim(),
          monto,
          metodo_pago: String(fg['Método Pago'] ?? fg['Metodo Pago'] ?? 'Efectivo').trim(),
          created_at: ahora,
          updated_at: ahora,
          sincronizado: 0
        });
        gastosInsertados++;
      }
    }

    await registrarAuditoria('repuestos', crypto.randomUUID(), 'IMPORTAR_EXCEL', null, {
      codigo: 'EXCEL',
      nombre: `Importación Excel (${productosInsertados} productos, ${gastosInsertados} gastos)`,
      cantidad: productosInsertados,
      venta: 0
    });

    await renderizarTodo();
    alert(`Importación completada:\n• ${productosInsertados} productos cargados al inventario.\n${gastosInsertados > 0 ? `• ${gastosInsertados} gastos cargados.\n` : ''}Sincronizando con la nube...`);
    sincronizarDatos(false);
  } catch (err) {
    alert(`No se pudo leer el archivo de Excel: ${err.message}`);
  }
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
    await sincronizarDatos(false);
  } catch (err) {
    mostrarErrorCaja('usr-error', `No se pudo enviar invitación: ${err.message}`);
  }
}

function formatearDetalleLog(accion, det) {
  if (!det) return '';
  if (typeof det === 'string') return det;

  if (accion === 'CREAR_REPUESTO' || accion === 'REINGRESO_PRODUCTO' || accion === 'MODIFICAR_PRODUCTO' || accion === 'IMPORTAR_EXCEL') {
    const cant = det.cantidad ?? det.stock ?? det.stock_actual ?? 0;
    const venta = det.venta ?? det.precio_venta ?? 0;
    return `${det.nombre || ''} (Cód: ${det.codigo || '-'}) • Cantidad: ${cant} • Venta: $${formatearNumeroPuntos(venta)}`;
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
    accion === 'VENTA_EDITADA' ||
    accion === 'PAGO_PENDIENTE_REGISTRADO' ||
    accion === 'SUMA_PAGO_PENDIENTE' ||
    accion === 'PAGO_PENDIENTE_COBRADO' ||
    accion === 'FIADO_PAGADO'
  ) {
    const items = Array.isArray(det.items) ? det.items.join(', ') : '';
    const metodoTxt = esMetodoPagoPendiente(det.metodo) ? 'Pagos Pendientes' : (det.metodo || '');
    return `${items ? items + ' • ' : ''}Total: $${formatearNumeroPuntos(det.total || 0)} (${metodoTxt}) • Cliente: ${det.cliente || 'Mostrador'}`;
  }
  if (accion === 'GASTO_REGISTRADO') {
    return `${det.categoria || ''}: ${det.descripcion || ''} • -$${formatearNumeroPuntos(det.monto || 0)} (${det.metodo || ''})`;
  }
  return JSON.stringify(det);
}

async function renderizarTodo() {
  const sesion = getSession();
  if (!sesion) return;
  const esAdmin = sesion.usuario.rol === 'ADMIN';
  const filtroPos = (document.getElementById('buscador-repuestos')?.value || '').toLowerCase();
  const filtroInv = (document.getElementById('buscador-inventario')?.value || '').toLowerCase();

  const repuestos = await db.repuestos.filter(r => !r.deleted_at).toArray();

  // 0. Actualiza el Dashboard de Inicio
  await renderizarDashboardInicio(repuestos);

  // 1. Actualiza la lista paginada de productos disponibles en Punto de Venta (8 por página)
  const disponiblesPOS = repuestos.filter(r =>
    r.stock_actual > 0 &&
    (
      r.nombre.toLowerCase().includes(filtroPos) ||
      r.codigo.toLowerCase().includes(filtroPos) ||
      (r.marca_compatible || '').toLowerCase().includes(filtroPos)
    )
  );

  const totalPaginasPOS = Math.max(1, Math.ceil(disponiblesPOS.length / PRODUCTOS_POR_PAGINA_POS));
  if (paginaPOSActual > totalPaginasPOS) paginaPOSActual = totalPaginasPOS;

  const inicioSlice = (paginaPOSActual - 1) * PRODUCTOS_POR_PAGINA_POS;
  const paginaActualItems = disponiblesPOS.slice(inicioSlice, inicioSlice + PRODUCTOS_POR_PAGINA_POS);

  const posLista = document.getElementById('pos-resultados');
  posLista.innerHTML = disponiblesPOS.length === 0 ? '<p style="color:var(--muted);">No hay productos disponibles con cantidad mayor a 0.</p>' : '';
  paginaActualItems.forEach(r => {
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
          <div><strong>$${formatearNumeroPuntos(r.precio_venta)}</strong></div>
          <button class="small" onclick='agregarAlCarrito(${JSON.stringify({ id: r.id, nombre: r.nombre, precio_venta: r.precio_venta, stock_actual: r.stock_actual })})'>+ Agregar</button>
        </div>
      </div>`;
  });

  // Actualiza barra de paginación POS (ubicada encima de los productos)
  const pagBar = document.getElementById('pos-paginacion');
  if (pagBar) {
    if (disponiblesPOS.length > PRODUCTOS_POR_PAGINA_POS) {
      pagBar.classList.remove('hidden');
      document.getElementById('pos-pagina-info').textContent = `Página ${paginaPOSActual} de ${totalPaginasPOS}`;
      document.getElementById('btn-pos-anterior').disabled = paginaPOSActual <= 1;
      document.getElementById('btn-pos-siguiente').disabled = paginaPOSActual >= totalPaginasPOS;
    } else {
      pagBar.classList.add('hidden');
    }
  }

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
            <small>Venta: <strong>$${formatearNumeroPuntos(r.precio_venta)}</strong> ${esAdmin ? `| Costo: $${formatearNumeroPuntos(r.precio_compra)}` : ''}</small><br>
            ${esAdmin ? `<small style="color:#7c3aed; font-weight:600;">Costo total (${cantSegura} und): $${formatearNumeroPuntos(costoTotalFila)}</small><br>` : ''}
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
            <strong style="color:var(--danger);">-$${formatearNumeroPuntos(g.monto)}</strong>
          </div>
          <div class="log-detalle">${g.descripcion} (${g.metodo_pago})</div>
          <small style="color:var(--muted);">${fecha} • ${g.sincronizado ? '☁️ Respaldado' : '📱 Pendiente subir'}</small>
        </div>`;
    });
  }
  if (totalGastosEl) totalGastosEl.textContent = `Total: $${formatearNumeroPuntos(totalGastos)}`;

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
// SECCIÓN 10: NAVEGACIÓN TÁCTIL HORIZONTAL (BLOQUEADA AL EDITAR FORMULARIOS)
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

(function inicializarGestosHorizontales() {
  let inicioX = 0;
  let inicioY = 0;
  let gestoValido = false;

  const hayFormularioAbierto = () => {
    const idsBloqueo = [
      'card-registro-producto',
      'card-crear-empleado',
      'box-editar-venta',
      'box-cobro-pendiente'
    ];
    return idsBloqueo.some(id => {
      const el = document.getElementById(id);
      return el && !el.classList.contains('hidden');
    });
  };

  const esElementoInteractivo = (target) => {
    if (!target) return false;
    return Boolean(target.closest('input, select, textarea, button, a, label, form, .table-responsive, .recibo-card'));
  };

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || hayFormularioAbierto() || esElementoInteractivo(e.target)) {
      gestoValido = false;
      return;
    }
    inicioX = e.touches[0].clientX;
    inicioY = e.touches[0].clientY;
    gestoValido = true;
  }, { passive: true });

  document.addEventListener('touchend', (e) => {
    if (!gestoValido || e.changedTouches.length !== 1 || hayFormularioAbierto()) return;
    gestoValido = false;

    const deltaX = e.changedTouches[0].clientX - inicioX;
    const deltaY = e.changedTouches[0].clientY - inicioY;

    if (Math.abs(deltaX) > 65 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5) {
      cambiarTabPorDireccion(deltaX < 0 ? 1 : -1);
    }
  }, { passive: true });
})();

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