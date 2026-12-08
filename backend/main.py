"""
PROPÓSITO DEL ARCHIVO:
Núcleo principal del servidor API REST construido con FastAPI para el Taller de Guadañas.
Gestiona:
1. Conexión a PostgreSQL (o SQLite local) y migraciones automáticas de esquema multi-tenant (multi-negocio).
2. Modelos de datos (Usuarios, Repuestos, Ventas, Detalle de Ventas, Gastos y Auditoría).
3. Autenticación, registro público, eliminación de cuenta e invitaciones/gestión de equipos de trabajo.
4. Endpoints de sincronización bidireccional (/sync/push y /sync/pull) para funcionamiento offline-first.
"""

from fastapi import FastAPI, Depends, HTTPException, Header
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import List, Optional, Any
from datetime import datetime, timezone, timedelta
from sqlalchemy import (
    create_engine,
    Column,
    String,
    Integer,
    Float,
    Boolean,
    DateTime,
    ForeignKey,
    JSON,
    text,
    inspect,
)
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import sessionmaker, declarative_base, Session
import os
import re
import uuid
import jwt
from passlib.context import CryptContext

# --- CONFIGURACIÓN DE BASE DE DATOS Y SEGURIDAD ---
DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./guadanas.db")
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)

SECRET_KEY = os.getenv("SECRET_KEY", "cambia-esta-clave-secreta-en-render-2026")
ALGORITHM = "HS256"

# Argumentos especiales solo si se usa SQLite local para evitar bloqueo de hilos
connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args, pool_pre_ping=True)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

# Contexto para encriptar y verificar contraseñas con bcrypt
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


def a_uuid(valor) -> Optional[uuid.UUID]:
    """Convierte de forma segura un texto o valor a objeto UUID de Python."""
    if valor is None:
        return None
    if isinstance(valor, uuid.UUID):
        return valor
    return uuid.UUID(str(valor))


# --- MODELOS DE BASE DE DATOS (COMPATIBLES CON UUID EN POSTGRESQL) ---
class Usuario(Base):
    """Representa a los usuarios (Administradores y Vendedores) y su pertenencia a un negocio o equipo."""
    __tablename__ = "usuarios"
    id = Column(PG_UUID(as_uuid=True), primary_key=True, index=True, default=uuid.uuid4)
    negocio_id = Column(PG_UUID(as_uuid=True), nullable=True, index=True)  # Negocio activo actual
    propio_negocio_id = Column(PG_UUID(as_uuid=True), nullable=True)       # Negocio privado original del usuario
    rol_propio = Column(String, default="ADMIN")                           # Rol en su propio negocio
    invitacion_negocio_id = Column(PG_UUID(as_uuid=True), nullable=True)   # ID del negocio que lo invitó
    invitacion_rol = Column(String, nullable=True)                         # Rol ofrecido en la invitación
    invitacion_remitente = Column(String, nullable=True)                   # Nombre de quien envió la invitación
    nombre = Column(String, nullable=False)
    email = Column(String, unique=True, index=True, nullable=False)
    password_hash = Column(String, nullable=False)
    rol = Column(String, default="VENDEDOR")                               # Rol actual ('ADMIN' o 'VENDEDOR')
    activo = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class Repuesto(Base):
    """Representa los productos/repuestos del inventario de cada negocio."""
    __tablename__ = "repuestos"
    id = Column(PG_UUID(as_uuid=True), primary_key=True, index=True, default=uuid.uuid4)
    negocio_id = Column(PG_UUID(as_uuid=True), nullable=True, index=True)
    codigo = Column(String, index=True, nullable=False)
    nombre = Column(String, nullable=False)
    marca_compatible = Column(String, default="")
    categoria = Column(String, default="General")
    foto = Column(String, nullable=True)                                   # Foto codificada en Base64 o URL
    precio_compra = Column(Float, default=0.0)
    precio_venta = Column(Float, nullable=False)
    stock_actual = Column(Integer, default=0)
    stock_minimo = Column(Integer, default=3)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_by = Column(PG_UUID(as_uuid=True), nullable=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)            # Borrado lógico (soft delete)


class Venta(Base):
    """Encabezado de cada venta o servicio registrado en el punto de venta."""
    __tablename__ = "ventas"
    id = Column(PG_UUID(as_uuid=True), primary_key=True, index=True, default=uuid.uuid4)
    negocio_id = Column(PG_UUID(as_uuid=True), nullable=True, index=True)
    usuario_id = Column(PG_UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    cliente_nombre = Column(String, default="Mostrador")
    metodo_pago = Column(String, default="Efectivo")
    total = Column(Float, nullable=False)
    estado = Column(String, default="COMPLETADA")                          # COMPLETADA o PENDIENTE
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class DetalleVenta(Base):
    """Renglones o ítems individuales pertenecientes a una venta."""
    __tablename__ = "detalle_ventas"
    id = Column(PG_UUID(as_uuid=True), primary_key=True, index=True, default=uuid.uuid4)
    venta_id = Column(PG_UUID(as_uuid=True), ForeignKey("ventas.id"), nullable=False)
    repuesto_id = Column(PG_UUID(as_uuid=True), ForeignKey("repuestos.id"), nullable=False)
    cantidad = Column(Integer, nullable=False)
    precio_unitario = Column(Float, nullable=False)
    subtotal = Column(Float, nullable=False)


class Gasto(Base):
    """Registro de salidas de dinero o gastos operativos del taller."""
    __tablename__ = "gastos"
    id = Column(PG_UUID(as_uuid=True), primary_key=True, index=True, default=uuid.uuid4)
    negocio_id = Column(PG_UUID(as_uuid=True), nullable=True, index=True)
    usuario_id = Column(PG_UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    categoria = Column(String, nullable=False)
    descripcion = Column(String, nullable=False)
    monto = Column(Float, nullable=False)
    metodo_pago = Column(String, default="Efectivo")
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class AuditoriaLog(Base):
    """Historial de auditoría que registra quién creó, editó o eliminó registros y cuándo."""
    __tablename__ = "auditoria_logs"
    id = Column(PG_UUID(as_uuid=True), primary_key=True, index=True, default=uuid.uuid4)
    negocio_id = Column(PG_UUID(as_uuid=True), nullable=True, index=True)
    usuario_id = Column(PG_UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    tabla_afectada = Column(String, nullable=False)
    registro_id = Column(PG_UUID(as_uuid=True), nullable=False)
    accion = Column(String, nullable=False)
    detalle_anterior = Column(JSON, nullable=True)
    detalle_nuevo = Column(JSON, nullable=True)
    fecha_hora = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


# Crea automáticamente las tablas en la base de datos si aún no existen
Base.metadata.create_all(bind=engine)


def migrar_esquema_multi_tenant():
    """
    Verifica las columnas existentes en PostgreSQL y agrega las nuevas columnas necesarias
    para el sistema multi-negocio e invitaciones sin perder datos previos.
    """
    inspector = inspect(engine)
    tablas = inspector.get_table_names()

    with engine.begin() as conn:
        if "usuarios" in tablas:
            cols_u = {c["name"] for c in inspector.get_columns("usuarios")}
            if "negocio_id" not in cols_u:
                conn.execute(text("ALTER TABLE usuarios ADD COLUMN negocio_id UUID"))
            if "propio_negocio_id" not in cols_u:
                conn.execute(text("ALTER TABLE usuarios ADD COLUMN propio_negocio_id UUID"))
            if "rol_propio" not in cols_u:
                conn.execute(text("ALTER TABLE usuarios ADD COLUMN rol_propio VARCHAR DEFAULT 'ADMIN'"))
            if "invitacion_negocio_id" not in cols_u:
                conn.execute(text("ALTER TABLE usuarios ADD COLUMN invitacion_negocio_id UUID"))
            if "invitacion_rol" not in cols_u:
                conn.execute(text("ALTER TABLE usuarios ADD COLUMN invitacion_rol VARCHAR"))
            if "invitacion_remitente" not in cols_u:
                conn.execute(text("ALTER TABLE usuarios ADD COLUMN invitacion_remitente VARCHAR"))
            if "created_at" not in cols_u:
                conn.execute(text("ALTER TABLE usuarios ADD COLUMN created_at TIMESTAMP WITH TIME ZONE"))
            if "updated_at" not in cols_u:
                conn.execute(text("ALTER TABLE usuarios ADD COLUMN updated_at TIMESTAMP WITH TIME ZONE"))

            # Migra datos si existía una columna antigua llamada negocio_propio_id
            if "negocio_propio_id" in cols_u:
                conn.execute(text("""
                    UPDATE usuarios
                    SET propio_negocio_id = CAST(negocio_propio_id AS UUID)
                    WHERE propio_negocio_id IS NULL
                      AND negocio_propio_id IS NOT NULL
                      AND negocio_propio_id ~ '^[0-9a-fA-F-]{36}$'
                """))

            # Completa valores por defecto para registros antiguos
            conn.execute(text("UPDATE usuarios SET propio_negocio_id = negocio_id WHERE propio_negocio_id IS NULL AND negocio_id IS NOT NULL"))
            conn.execute(text("UPDATE usuarios SET rol_propio = COALESCE(rol, 'ADMIN') WHERE rol_propio IS NULL"))
            conn.execute(text("UPDATE usuarios SET created_at = COALESCE(updated_at, NOW()) WHERE created_at IS NULL"))

        if "repuestos" in tablas:
            cols_r = {c["name"] for c in inspector.get_columns("repuestos")}
            if "negocio_id" not in cols_r:
                conn.execute(text("ALTER TABLE repuestos ADD COLUMN negocio_id UUID"))
            if "foto" not in cols_r:
                conn.execute(text("ALTER TABLE repuestos ADD COLUMN foto TEXT"))
            if "created_at" not in cols_r:
                conn.execute(text("ALTER TABLE repuestos ADD COLUMN created_at TIMESTAMP WITH TIME ZONE"))
            # Elimina restricción global de código único para permitir códigos repetidos entre distintos negocios
            conn.execute(text("ALTER TABLE repuestos DROP CONSTRAINT IF EXISTS repuestos_codigo_key"))

        # Agrega negocio_id a las tablas transaccionales si falta
        for tabla in ["ventas", "gastos", "auditoria_logs"]:
            if tabla in tablas:
                cols_t = {c["name"] for c in inspector.get_columns(tabla)}
                if "negocio_id" not in cols_t:
                    conn.execute(text(f"ALTER TABLE {tabla} ADD COLUMN negocio_id UUID"))

    # Asigna un UUID de negocio a usuarios huérfanos si existieran
    db = SessionLocal()
    try:
        for u in db.query(Usuario).all():
            if not u.negocio_id:
                u.negocio_id = uuid.uuid4()
            if not u.propio_negocio_id:
                u.propio_negocio_id = u.negocio_id
            if not u.rol_propio:
                u.rol_propio = u.rol or "ADMIN"
            if not u.created_at:
                u.created_at = u.updated_at or datetime.now(timezone.utc)
        db.commit()
    finally:
        db.close()


# Ejecuta la migración automática al arrancar el servidor
migrar_esquema_multi_tenant()

# Inicializa la aplicación FastAPI
app = FastAPI(title="Taller de Guadañas API", version="4.3.0")

# Configura CORS para permitir peticiones desde el frontend (PWA) alojado en cualquier dominio
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_db():
    """Provee una sesión de base de datos por cada solicitud HTTP."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def validar_password_segura(password: str):
    """Valida que la contraseña contenga al menos una letra y al menos un número."""
    if not password or not re.search(r"[A-Za-zÁÉÍÓÚáéíóúÑñ]", password) or not re.search(r"[0-9]", password):
        raise HTTPException(
            status_code=400,
            detail="Error en contraseña: debe tener números y mínimo una letra."
        )


def crear_token(usuario: Usuario) -> str:
    """Crea un token JWT con los datos esenciales del usuario y vigencia de 30 días."""
    payload = {
        "sub": str(usuario.id),
        "negocio_id": str(usuario.negocio_id) if usuario.negocio_id else None,
        "email": usuario.email,
        "rol": usuario.rol,
        "nombre": usuario.nombre,
        "exp": datetime.now(timezone.utc) + timedelta(days=30),
    }
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def serializar_sesion_usuario(usuario: Usuario) -> dict:
    """Formatea los datos del usuario para enviarlos al frontend, incluyendo invitaciones pendientes."""
    invitacion = None
    if usuario.invitacion_negocio_id:
        invitacion = {
            "negocio_id": str(usuario.invitacion_negocio_id),
            "rol": usuario.invitacion_rol or "VENDEDOR",
            "remitente": usuario.invitacion_remitente or "Administrador"
        }

    # Determina si el usuario está trabajando actualmente en el negocio de otra persona
    en_equipo_invitado = bool(
        usuario.propio_negocio_id and usuario.negocio_id and str(usuario.negocio_id) != str(usuario.propio_negocio_id)
    )

    return {
        "id": str(usuario.id),
        "negocio_id": str(usuario.negocio_id) if usuario.negocio_id else None,
        "nombre": usuario.nombre,
        "email": usuario.email,
        "rol": usuario.rol,
        "en_equipo_invitado": en_equipo_invitado,
        "invitacion_pendiente": invitacion
    }


def get_current_user(authorization: Optional[str] = Header(None), db: Session = Depends(get_db)) -> Usuario:
    """Verifica el encabezado Authorization Bearer y devuelve el usuario autenticado."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Token no proporcionado")
    token = authorization.split(" ")[1]
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id = a_uuid(payload.get("sub"))
        user = db.query(Usuario).filter(Usuario.id == user_id, Usuario.activo == True).first()
        if not user:
            raise HTTPException(status_code=401, detail="Usuario no válido o cuenta eliminada")
        return user
    except (jwt.PyJWTError, ValueError):
        raise HTTPException(status_code=401, detail="Token expirado o inválido")


# --- ESQUEMAS PYDANTIC (VALIDACIÓN DE DATOS DE ENTRADA/SALIDA) ---
class LoginRequest(BaseModel):
    email: str
    password: str


class RegistroPublicoRequest(BaseModel):
    nombre: str
    email: str
    password: str


class CrearUsuarioEquipoRequest(BaseModel):
    nombre: Optional[str] = ""
    email: str
    password: Optional[str] = ""
    rol: str = Field(default="VENDEDOR", pattern="^(ADMIN|VENDEDOR)$")


class RepuestoSync(BaseModel):
    id: str
    codigo: str
    nombre: str
    marca_compatible: str = ""
    categoria: str = "General"
    foto: Optional[str] = None
    precio_compra: float = 0.0
    precio_venta: float
    stock_actual: int
    stock_minimo: int = 3
    created_at: Optional[datetime] = None
    updated_at: datetime
    updated_by: Optional[str] = None
    deleted_at: Optional[datetime] = None


class DetalleVentaSync(BaseModel):
    id: str
    venta_id: str
    repuesto_id: str
    cantidad: int
    precio_unitario: float
    subtotal: float


class VentaSync(BaseModel):
    id: str
    usuario_id: str
    cliente_nombre: str = "Mostrador"
    metodo_pago: str = "Efectivo"
    total: float
    estado: str = "COMPLETADA"
    created_at: datetime
    updated_at: datetime
    detalles: List[DetalleVentaSync] = []


class GastoSync(BaseModel):
    id: str
    usuario_id: str
    categoria: str
    descripcion: str
    monto: float
    metodo_pago: str = "Efectivo"
    created_at: datetime
    updated_at: datetime


class AuditoriaSync(BaseModel):
    id: str
    usuario_id: str
    tabla_afectada: str
    registro_id: str
    accion: str
    detalle_anterior: Optional[Any] = None
    detalle_nuevo: Optional[Any] = None
    fecha_hora: datetime


class PushPayload(BaseModel):
    """Estructura del paquete de datos enviados desde el dispositivo local al servidor."""
    repuestos: List[RepuestoSync] = []
    eliminados: List[str] = []
    ventas: List[VentaSync] = []
    gastos: List[GastoSync] = []
    auditoria: List[AuditoriaSync] = []


# --- ENDPOINTS DE LA API ---
@app.get("/health")
def health_check():
    """Endpoint ligero para comprobar si el servidor está en línea y responder la hora UTC."""
    return {"status": "ok", "time": datetime.now(timezone.utc).isoformat()}


@app.post("/auth/register")
def registrar_cuenta_administrador(req: RegistroPublicoRequest, db: Session = Depends(get_db)):
    """Crea una nueva cuenta de Administrador con su propio espacio de negocio aislado."""
    email_limpio = req.email.strip().lower()
    if not email_limpio or "@" not in email_limpio:
        raise HTTPException(status_code=400, detail="Ingresa un correo electrónico válido.")

    validar_password_segura(req.password)

    if db.query(Usuario).filter(Usuario.email == email_limpio).first():
        raise HTTPException(status_code=400, detail="Este correo electrónico ya está registrado. Inicia sesión o usa otro correo.")

    negocio_id = uuid.uuid4()
    nombre_limpio = req.nombre.strip() or "Administrador"
    ahora = datetime.now(timezone.utc)

    nuevo_usuario = Usuario(
        id=uuid.uuid4(),
        negocio_id=negocio_id,
        propio_negocio_id=negocio_id,
        rol_propio="ADMIN",
        nombre=nombre_limpio,
        email=email_limpio,
        password_hash=pwd_context.hash(req.password),
        rol="ADMIN",
        activo=True,
        created_at=ahora,
        updated_at=ahora,
    )
    db.add(nuevo_usuario)
    db.commit()
    db.refresh(nuevo_usuario)

    token = crear_token(nuevo_usuario)
    return {
        "access_token": token,
        "usuario": serializar_sesion_usuario(nuevo_usuario),
    }


@app.post("/auth/login")
def login(req: LoginRequest, db: Session = Depends(get_db)):
    """Autentica a un usuario por correo y contraseña devolviendo su token JWT y perfil."""
    email_limpio = req.email.strip().lower()
    user = db.query(Usuario).filter(Usuario.email == email_limpio, Usuario.activo == True).first()
    if not user or not pwd_context.verify(req.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Correo o contraseña incorrectos")

    token = crear_token(user)
    return {
        "access_token": token,
        "usuario": serializar_sesion_usuario(user),
    }


@app.delete("/auth/eliminar-cuenta")
@app.post("/auth/eliminar-cuenta")
def eliminar_mi_cuenta(current_user: Usuario = Depends(get_current_user), db: Session = Depends(get_db)):
    """
    Elimina la cuenta del usuario actual.
    Si hay otros miembros en el taller, reasigna sus registros para no perder datos compartidos.
    Si es el único usuario del taller, borra todos los datos asociados al negocio.
    """
    usuario_db = db.query(Usuario).filter(Usuario.id == current_user.id).first()
    if not usuario_db:
        raise HTTPException(status_code=404, detail="Cuenta no encontrada.")

    negocio_id_actual = usuario_db.negocio_id
    negocio_propio_id = usuario_db.propio_negocio_id

    otros_admins = db.query(Usuario).filter(
        Usuario.negocio_id == negocio_id_actual,
        Usuario.id != usuario_db.id,
        Usuario.rol == "ADMIN",
        Usuario.activo == True
    ).all()

    otros_usuarios_negocio = db.query(Usuario).filter(
        Usuario.negocio_id == negocio_id_actual,
        Usuario.id != usuario_db.id,
        Usuario.activo == True
    ).all()

    # Si hay otros administradores o miembros en el negocio, reasignar registros y conservar toda la información del taller
    if len(otros_admins) > 0 or len(otros_usuarios_negocio) > 0:
        receptor = otros_admins[0] if len(otros_admins) > 0 else otros_usuarios_negocio[0]
        db.query(Venta).filter(Venta.usuario_id == usuario_db.id).update({"usuario_id": receptor.id}, synchronize_session=False)
        db.query(Gasto).filter(Gasto.usuario_id == usuario_db.id).update({"usuario_id": receptor.id}, synchronize_session=False)
        db.query(AuditoriaLog).filter(AuditoriaLog.usuario_id == usuario_db.id).update({"usuario_id": receptor.id}, synchronize_session=False)
        db.query(Repuesto).filter(Repuesto.updated_by == usuario_db.id).update({"updated_by": None}, synchronize_session=False)

        db.delete(usuario_db)
        db.commit()
        return {
            "mensaje": "Tu cuenta fue eliminada. Los demás administradores y toda la información del taller se conservan intactos."
        }

    # Si es el último administrador único sin equipo, borrar toda su información
    for neg_id in {negocio_id_actual, negocio_propio_id}:
        if not neg_id:
            continue
        ventas_neg = db.query(Venta.id).filter(Venta.negocio_id == neg_id).all()
        ids_v = [v[0] for v in ventas_neg]
        if ids_v:
            db.query(DetalleVenta).filter(DetalleVenta.venta_id.in_(ids_v)).delete(synchronize_session=False)
            db.query(Venta).filter(Venta.negocio_id == neg_id).delete(synchronize_session=False)

        db.query(Gasto).filter(Gasto.negocio_id == neg_id).delete(synchronize_session=False)
        db.query(AuditoriaLog).filter(AuditoriaLog.negocio_id == neg_id).delete(synchronize_session=False)
        db.query(Repuesto).filter(Repuesto.negocio_id == neg_id).delete(synchronize_session=False)

    db.delete(usuario_db)
    db.commit()
    return {"mensaje": "Tu cuenta y toda tu información privada han sido eliminadas por completo."}


@app.post("/usuarios")
def invitar_o_crear_usuario(
    req: CrearUsuarioEquipoRequest,
    current_user: Usuario = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Permite a un ADMIN invitar a un usuario existente a su equipo o crear una cuenta nueva
    dejándole lista la invitación para unirse al taller.
    """
    if current_user.rol != "ADMIN":
        raise HTTPException(status_code=403, detail="Solo el Administrador puede invitar o gestionar equipo.")

    email_limpio = req.email.strip().lower()
    if not email_limpio or "@" not in email_limpio:
        raise HTTPException(status_code=400, detail="Ingresa un correo electrónico válido.")

    if email_limpio == current_user.email.lower():
        raise HTTPException(status_code=400, detail="No puedes enviarte una invitación a ti mismo.")

    existente = db.query(Usuario).filter(Usuario.email == email_limpio).first()

    # Caso 1: El correo ya tiene cuenta registrada -> se envía invitación
    if existente:
        if existente.negocio_id == current_user.negocio_id and existente.activo:
            raise HTTPException(status_code=400, detail="Este usuario ya forma parte activa de tu equipo.")

        existente.invitacion_negocio_id = current_user.negocio_id
        existente.invitacion_rol = req.rol
        existente.invitacion_remitente = current_user.nombre
        existente.activo = True
        db.commit()
        return {
            "mensaje": f"Invitación enviada a {existente.nombre} ({email_limpio}). Cuando entre a su cuenta podrá aceptar o rechazar unirse a tu equipo."
        }

    # Caso 2: Correo nuevo -> se crea la cuenta con su propio espacio y la invitación pendiente
    validar_password_segura(req.password or "")
    nombre_limpio = (req.nombre or "").strip() or email_limpio.split("@")[0]

    negocio_propio_id = uuid.uuid4()
    ahora = datetime.now(timezone.utc)

    nuevo = Usuario(
        id=uuid.uuid4(),
        negocio_id=negocio_propio_id,
        propio_negocio_id=negocio_propio_id,
        rol_propio="ADMIN",
        invitacion_negocio_id=current_user.negocio_id,
        invitacion_rol=req.rol,
        invitacion_remitente=current_user.nombre,
        nombre=nombre_limpio,
        email=email_limpio,
        password_hash=pwd_context.hash(req.password),
        rol="ADMIN",
        activo=True,
        created_at=ahora,
        updated_at=ahora,
    )
    db.add(nuevo)
    db.commit()
    return {
        "mensaje": f"Cuenta creada para {nombre_limpio} ({email_limpio}) con invitación pendiente para unirse a tu equipo como {req.rol}."
    }


@app.post("/equipo/responder-invitacion")
def responder_invitacion(
    aceptar: bool,
    current_user: Usuario = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Permite al usuario aceptar (cambiando su negocio activo) o rechazar una invitación de equipo."""
    usuario_db = db.query(Usuario).filter(Usuario.id == current_user.id).first()
    if not usuario_db or not usuario_db.invitacion_negocio_id:
        raise HTTPException(status_code=400, detail="No tienes invitaciones pendientes en este momento.")

    if aceptar:
        if not usuario_db.propio_negocio_id:
            usuario_db.propio_negocio_id = usuario_db.negocio_id
            usuario_db.rol_propio = usuario_db.rol

        usuario_db.negocio_id = usuario_db.invitacion_negocio_id
        usuario_db.rol = usuario_db.invitacion_rol or "VENDEDOR"
        usuario_db.invitacion_negocio_id = None
        usuario_db.invitacion_rol = None
        usuario_db.invitacion_remitente = None
        usuario_db.updated_at = datetime.now(timezone.utc)
        db.commit()
        db.refresh(usuario_db)

        token = crear_token(usuario_db)
        return {
            "mensaje": f"Te has unido al equipo como {usuario_db.rol}. Tus datos anteriores siguen guardados por si decides salir.",
            "access_token": token,
            "usuario": serializar_sesion_usuario(usuario_db),
        }
    else:
        usuario_db.invitacion_negocio_id = None
        usuario_db.invitacion_rol = None
        usuario_db.invitacion_remitente = None
        db.commit()
        db.refresh(usuario_db)

        token = crear_token(usuario_db)
        return {
            "mensaje": "Has rechazado la invitación. Sigues en tu cuenta privada.",
            "access_token": token,
            "usuario": serializar_sesion_usuario(usuario_db),
        }


@app.post("/equipo/salir")
def salir_del_equipo(
    current_user: Usuario = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Permite a un miembro invitado abandonar el equipo y volver a su espacio privado original."""
    usuario_db = db.query(Usuario).filter(Usuario.id == current_user.id).first()
    if not usuario_db:
        raise HTTPException(status_code=404, detail="Usuario no encontrado.")

    if not usuario_db.propio_negocio_id or str(usuario_db.negocio_id) == str(usuario_db.propio_negocio_id):
        raise HTTPException(status_code=400, detail="Actualmente ya estás en tu propio espacio privado.")

    usuario_db.negocio_id = usuario_db.propio_negocio_id
    usuario_db.rol = usuario_db.rol_propio or "ADMIN"
    usuario_db.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(usuario_db)

    token = crear_token(usuario_db)
    return {
        "mensaje": "Has salido del equipo. Toda la información que tenías antes de entrar ha sido restaurada.",
        "access_token": token,
        "usuario": serializar_sesion_usuario(usuario_db),
    }


@app.post("/sync/push")
def sync_push(
    payload: PushPayload,
    current_user: Usuario = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Recibe los cambios pendientes desde la base de datos local (IndexedDB) del cliente
    y los aplica en PostgreSQL respetando roles y marcas de tiempo (updated_at).
    """
    neg_id = current_user.negocio_id
    procesados = {"repuestos": 0, "eliminados": 0, "ventas": 0, "gastos": 0, "auditoria": 0}

    # 1. Procesa eliminaciones definitivas de repuestos (solo ADMIN)
    if current_user.rol == "ADMIN":
        for del_id_str in payload.eliminados:
            del_id = a_uuid(del_id_str)
            existente = db.query(Repuesto).filter(Repuesto.id == del_id, Repuesto.negocio_id == neg_id).first()
            if existente:
                db.query(DetalleVenta).filter(DetalleVenta.repuesto_id == del_id).delete()
                db.delete(existente)
                procesados["eliminados"] += 1

    # 2. Procesa creación o actualización de repuestos (solo gana el registro más reciente)
    for r in payload.repuestos:
        rep_id = a_uuid(r.id)
        existente = db.query(Repuesto).filter(Repuesto.id == rep_id, Repuesto.negocio_id == neg_id).first()
        if not existente:
            if current_user.rol != "ADMIN":
                continue
            nuevo_rep = Repuesto(
                id=rep_id,
                negocio_id=neg_id,
                codigo=r.codigo,
                nombre=r.nombre,
                marca_compatible=r.marca_compatible,
                categoria=r.categoria,
                foto=r.foto,
                precio_compra=r.precio_compra,
                precio_venta=r.precio_venta,
                stock_actual=max(0, r.stock_actual),
                stock_minimo=r.stock_minimo,
                created_at=r.created_at or r.updated_at,
                updated_at=r.updated_at,
                updated_by=a_uuid(r.updated_by) if r.updated_by else current_user.id,
                deleted_at=r.deleted_at,
            )
            db.add(nuevo_rep)
            procesados["repuestos"] += 1
        else:
            if r.updated_at > existente.updated_at:
                if current_user.rol == "ADMIN":
                    existente.codigo = r.codigo
                    existente.nombre = r.nombre
                    existente.marca_compatible = r.marca_compatible
                    existente.categoria = r.categoria
                    existente.foto = r.foto
                    existente.precio_compra = r.precio_compra
                    existente.precio_venta = r.precio_venta
                    existente.stock_minimo = r.stock_minimo
                    existente.deleted_at = r.deleted_at
                    if r.created_at:
                        existente.created_at = r.created_at
                existente.stock_actual = max(0, r.stock_actual)
                existente.updated_at = r.updated_at
                existente.updated_by = current_user.id
                procesados["repuestos"] += 1

    # 3. Procesa ventas nuevas y abonos/actualizaciones de ventas existentes
    for v in payload.ventas:
        venta_id = a_uuid(v.id)
        venta_existente = db.query(Venta).filter(Venta.id == venta_id, Venta.negocio_id == neg_id).first()
        if not venta_existente:
            nueva_venta = Venta(
                id=venta_id,
                negocio_id=neg_id,
                usuario_id=a_uuid(v.usuario_id),
                cliente_nombre=v.cliente_nombre,
                metodo_pago=v.metodo_pago,
                total=v.total,
                estado=v.estado,
                created_at=v.created_at,
                updated_at=v.updated_at,
            )
            db.add(nueva_venta)
            db.flush()
            for d in v.detalles:
                rep_det_id = a_uuid(d.repuesto_id)
                db.add(
                    DetalleVenta(
                        id=a_uuid(d.id),
                        venta_id=venta_id,
                        repuesto_id=rep_det_id,
                        cantidad=d.cantidad,
                        precio_unitario=d.precio_unitario,
                        subtotal=d.subtotal,
                    )
                )
                # Descuenta la cantidad vendida del inventario del servidor
                rep = db.query(Repuesto).filter(Repuesto.id == rep_det_id, Repuesto.negocio_id == neg_id).first()
                if rep:
                    rep.stock_actual = max(0, rep.stock_actual - d.cantidad)
                    rep.updated_at = v.updated_at
            procesados["ventas"] += 1
        else:
            # Si la venta ya existía y fue actualizada (pago pendiente saldado o edición de factura por ADMIN)
            if v.updated_at > venta_existente.updated_at:
                venta_existente.cliente_nombre = v.cliente_nombre
                venta_existente.total = v.total
                venta_existente.estado = v.estado
                venta_existente.metodo_pago = v.metodo_pago
                venta_existente.updated_at = v.updated_at
                for d in v.detalles:
                    det_id = a_uuid(d.id)
                    det_existente = db.query(DetalleVenta).filter(DetalleVenta.id == det_id).first()
                    if not det_existente:
                        rep_det_id = a_uuid(d.repuesto_id)
                        db.add(
                            DetalleVenta(
                                id=det_id,
                                venta_id=venta_id,
                                repuesto_id=rep_det_id,
                                cantidad=d.cantidad,
                                precio_unitario=d.precio_unitario,
                                subtotal=d.subtotal,
                            )
                        )
                        rep = db.query(Repuesto).filter(Repuesto.id == rep_det_id, Repuesto.negocio_id == neg_id).first()
                        if rep:
                            rep.stock_actual = max(0, rep.stock_actual - d.cantidad)
                            rep.updated_at = v.updated_at
                    else:
                        det_existente.cantidad = d.cantidad
                        det_existente.precio_unitario = d.precio_unitario
                        det_existente.subtotal = d.subtotal
                procesados["ventas"] += 1

    # 4. Procesa gastos nuevos
    for g in payload.gastos:
        gasto_id = a_uuid(g.id)
        gasto_existente = db.query(Gasto).filter(Gasto.id == gasto_id, Gasto.negocio_id == neg_id).first()
        if not gasto_existente:
            db.add(
                Gasto(
                    id=gasto_id,
                    negocio_id=neg_id,
                    usuario_id=a_uuid(g.usuario_id),
                    categoria=g.categoria,
                    descripcion=g.descripcion,
                    monto=g.monto,
                    metodo_pago=g.metodo_pago,
                    created_at=g.created_at,
                    updated_at=g.updated_at,
                )
            )
            procesados["gastos"] += 1

    # 5. Procesa registros de auditoría
    for a in payload.auditoria:
        aud_id = a_uuid(a.id)
        if not db.query(AuditoriaLog).filter(AuditoriaLog.id == aud_id, AuditoriaLog.negocio_id == neg_id).first():
            db.add(
                AuditoriaLog(
                    id=aud_id,
                    negocio_id=neg_id,
                    usuario_id=a_uuid(a.usuario_id),
                    tabla_afectada=a.tabla_afectada,
                    registro_id=a_uuid(a.registro_id),
                    accion=a.accion,
                    detalle_anterior=a.detalle_anterior,
                    detalle_nuevo=a.detalle_nuevo,
                    fecha_hora=a.fecha_hora,
                )
            )
            procesados["auditoria"] += 1

    db.commit()
    return {"ok": True, "procesados": procesados, "server_time": datetime.now(timezone.utc).isoformat()}


@app.get("/sync/pull")
def sync_pull(
    current_user: Usuario = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Descarga el estado actualizado de todo el negocio (usuarios, repuestos, ventas, gastos y auditoría)
    para mantener sincronizada la base de datos local del dispositivo.
    """
    neg_id = current_user.negocio_id
    repuestos = db.query(Repuesto).filter(Repuesto.negocio_id == neg_id).all()
    usuarios = db.query(Usuario).filter(Usuario.negocio_id == neg_id).all()
    ventas = db.query(Venta).filter(Venta.negocio_id == neg_id).order_by(Venta.created_at.desc()).limit(250).all()
    gastos = db.query(Gasto).filter(Gasto.negocio_id == neg_id).order_by(Gasto.created_at.desc()).limit(250).all()

    ventas_data = []
    for v in ventas:
        detalles = db.query(DetalleVenta).filter(DetalleVenta.venta_id == v.id).all()
        ventas_data.append(
            {
                "id": str(v.id),
                "usuario_id": str(v.usuario_id),
                "cliente_nombre": v.cliente_nombre,
                "metodo_pago": v.metodo_pago,
                "total": float(v.total),
                "estado": v.estado,
                "created_at": v.created_at.isoformat(),
                "updated_at": v.updated_at.isoformat(),
                "detalles": [
                    {
                        "id": str(d.id),
                        "venta_id": str(d.venta_id),
                        "repuesto_id": str(d.repuesto_id),
                        "cantidad": d.cantidad,
                        "precio_unitario": float(d.precio_unitario),
                        "subtotal": float(d.subtotal),
                    }
                    for d in detalles
                ],
            }
        )

    # Solo los administradores descargan los registros de auditoría
    logs = []
    if current_user.rol == "ADMIN":
        logs = (
            db.query(AuditoriaLog)
            .filter(AuditoriaLog.negocio_id == neg_id)
            .order_by(AuditoriaLog.fecha_hora.desc())
            .limit(120)
            .all()
        )

    return {
        "server_time": datetime.now(timezone.utc).isoformat(),
        "usuario_actual": serializar_sesion_usuario(current_user),
        "usuarios": [
            {"id": str(u.id), "nombre": u.nombre, "email": u.email, "rol": u.rol, "activo": u.activo}
            for u in usuarios
        ],
        "repuestos": [
            {
                "id": str(r.id),
                "codigo": r.codigo,
                "nombre": r.nombre,
                "marca_compatible": r.marca_compatible,
                "categoria": r.categoria,
                "foto": r.foto,
                # Oculta el precio de compra si el usuario no es Administrador
                "precio_compra": float(r.precio_compra) if current_user.rol == "ADMIN" else 0.0,
                "precio_venta": float(r.precio_venta),
                "stock_actual": max(0, r.stock_actual),
                "stock_minimo": r.stock_minimo,
                "created_at": (r.created_at or r.updated_at).isoformat(),
                "updated_at": r.updated_at.isoformat(),
                "updated_by": str(r.updated_by) if r.updated_by else None,
                "deleted_at": r.deleted_at.isoformat() if r.deleted_at else None,
            }
            for r in repuestos
        ],
        "ventas": ventas_data,
        "gastos": [
            {
                "id": str(g.id),
                "usuario_id": str(g.usuario_id),
                "categoria": g.categoria,
                "descripcion": g.descripcion,
                "monto": float(g.monto),
                "metodo_pago": g.metodo_pago,
                "created_at": g.created_at.isoformat(),
                "updated_at": g.updated_at.isoformat(),
            }
            for g in gastos
        ],
        "auditoria": [
            {
                "id": str(l.id),
                "usuario_id": str(l.usuario_id),
                "tabla_afectada": l.tabla_afectada,
                "registro_id": str(l.registro_id),
                "accion": l.accion,
                "detalle_anterior": l.detalle_anterior,
                "detalle_nuevo": l.detalle_nuevo,
                "fecha_hora": l.fecha_hora.isoformat(),
            }
            for l in logs
        ],
    }