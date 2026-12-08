from datetime import datetime, timezone
from typing import List, Optional, Any
import os
import re
import uuid
import traceback

from fastapi import FastAPI, Depends, HTTPException, Header, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import (
    create_engine,
    Column,
    String,
    Integer,
    Float,
    Boolean,
    DateTime,
    Text,
    ForeignKey,
    JSON,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import declarative_base, sessionmaker, Session
from passlib.context import CryptContext
import jwt

# ==============================================================================
# CONFIGURACIÓN DE BASE DE DATOS Y SEGURIDAD
# ==============================================================================
DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql://postgres:postgres@localhost:5432/taller_guadanas",
)
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)

SECRET_KEY = os.getenv("SECRET_KEY", "clave_secreta_taller_guadanas_2026")
ALGORITHM = "HS256"

engine = create_engine(DATABASE_URL, pool_pre_ping=True)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

app = FastAPI(title="API Taller de Guadañas")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(Exception)
async def manejador_excepciones_global(request: Request, exc: Exception):
    print("ERROR INTERNO EN API:", traceback.format_exc())
    return JSONResponse(
        status_code=500,
        content={"detail": f"Error interno del servidor: {type(exc).__name__} - {str(exc)}"},
        headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "*",
            "Access-Control-Allow-Headers": "*",
        },
    )


# ==============================================================================
# MODELOS DE BASE DE DATOS (POSTGRESQL)
# ==============================================================================
class Negocio(Base):
    __tablename__ = "negocios"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    nombre = Column(String(150), nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class Usuario(Base):
    __tablename__ = "usuarios"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    negocio_id = Column(UUID(as_uuid=True), ForeignKey("negocios.id"), nullable=False)
    negocio_origen_id = Column(UUID(as_uuid=True), nullable=True)
    rol_origen = Column(String(20), nullable=True)
    nombre = Column(String(120), nullable=False)
    email = Column(String(150), unique=True, nullable=False, index=True)
    password_hash = Column(String(255), nullable=False)
    rol = Column(String(20), default="ADMIN")
    activo = Column(Boolean, default=True)
    invitacion_negocio_id = Column(UUID(as_uuid=True), nullable=True)
    invitacion_rol = Column(String(20), nullable=True)
    invitacion_remitente = Column(String(120), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class Repuesto(Base):
    __tablename__ = "repuestos"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    negocio_id = Column(UUID(as_uuid=True), ForeignKey("negocios.id"), nullable=False)
    codigo = Column(String(80), nullable=False, index=True)
    nombre = Column(String(200), nullable=False)
    marca_compatible = Column(String(200), nullable=True)
    categoria = Column(String(80), default="General")
    foto = Column(Text, nullable=True)
    precio_compra = Column(Float, default=0.0)
    precio_venta = Column(Float, default=0.0)
    stock_actual = Column(Integer, default=0)
    stock_minimo = Column(Integer, default=3)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_by = Column(UUID(as_uuid=True), nullable=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)


class Venta(Base):
    __tablename__ = "ventas"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    negocio_id = Column(UUID(as_uuid=True), ForeignKey("negocios.id"), nullable=False)
    usuario_id = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    cliente_nombre = Column(String(150), default="Mostrador")
    metodo_pago = Column(String(60), default="Efectivo")
    total = Column(Float, default=0.0)
    estado = Column(String(40), default="COMPLETADA")
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class DetalleVenta(Base):
    __tablename__ = "detalle_ventas"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    venta_id = Column(UUID(as_uuid=True), ForeignKey("ventas.id"), nullable=False)
    repuesto_id = Column(UUID(as_uuid=True), ForeignKey("repuestos.id"), nullable=False)
    cantidad = Column(Integer, nullable=False)
    precio_unitario = Column(Float, nullable=False)
    subtotal = Column(Float, nullable=False)


class Gasto(Base):
    __tablename__ = "gastos"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    negocio_id = Column(UUID(as_uuid=True), ForeignKey("negocios.id"), nullable=False)
    usuario_id = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    categoria = Column(String(80), nullable=False)
    descripcion = Column(String(255), nullable=False)
    monto = Column(Float, nullable=False)
    metodo_pago = Column(String(60), default="Efectivo")
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class AuditoriaLog(Base):
    __tablename__ = "auditoria_logs"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    negocio_id = Column(UUID(as_uuid=True), ForeignKey("negocios.id"), nullable=False)
    usuario_id = Column(UUID(as_uuid=True), nullable=True)
    tabla_afectada = Column(String(60), nullable=False)
    registro_id = Column(String(80), nullable=False)
    accion = Column(String(80), nullable=False)
    detalle_anterior = Column(JSON, nullable=True)
    detalle_nuevo = Column(JSON, nullable=True)
    fecha_hora = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


Base.metadata.create_all(bind=engine)
from sqlalchemy import text

with engine.begin() as conn:
    conn.execute(text("ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS negocio_origen_id UUID;"))
    conn.execute(text("ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS rol_origen VARCHAR(20);"))
    conn.execute(text("ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS invitacion_negocio_id UUID;"))
    conn.execute(text("ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS invitacion_rol VARCHAR(20);"))
    conn.execute(text("ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS invitacion_remitente VARCHAR(120);"))
    conn.execute(text("ALTER TABLE repuestos ADD COLUMN IF NOT EXISTS updated_by UUID;"))
    conn.execute(text("ALTER TABLE repuestos ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;"))
    conn.execute(text("ALTER TABLE ventas DROP CONSTRAINT IF EXISTS ventas_estado_check;"))
    conn.execute(text("ALTER TABLE auditoria_logs ALTER COLUMN registro_id TYPE VARCHAR(80) USING registro_id::text;"))


# ==============================================================================
# UTILIDADES DE AUTENTICACIÓN Y VALIDACIÓN
# ==============================================================================
def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def a_uuid(valor: Any) -> uuid.UUID:
    if isinstance(valor, uuid.UUID):
        return valor
    return uuid.UUID(str(valor))


def validar_password_segura(password: str):
    if not re.search(r"[A-Za-zÁÉÍÓÚáéíóúÑñ]", password) or not re.search(r"[0-9]", password):
        raise HTTPException(
            status_code=400,
            detail="La contraseña debe tener números y mínimo una letra.",
        )


def crear_token(user_id: uuid.UUID) -> str:
    payload = {"sub": str(user_id)}
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def serializar_usuario(u: Usuario) -> dict:
    inv = None
    if u.invitacion_negocio_id:
        inv = {
            "negocio_id": str(u.invitacion_negocio_id),
            "rol": u.invitacion_rol or "VENDEDOR",
            "remitente": u.invitacion_remitente or "Administrador",
        }
    return {
        "id": str(u.id),
        "negocio_id": str(u.negocio_id),
        "nombre": u.nombre,
        "email": u.email,
        "rol": u.rol,
        "activo": u.activo,
        "en_equipo_invitado": bool(u.negocio_origen_id and u.negocio_origen_id != u.negocio_id),
        "invitacion_pendiente": inv,
    }


def obtener_usuario_actual(
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
) -> Usuario:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Token no proporcionado.")
    token = authorization.split(" ", 1)[1]
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id = a_uuid(payload.get("sub"))
    except Exception:
        raise HTTPException(status_code=401, detail="Token inválido o expirado.")

    usuario = db.query(Usuario).filter(Usuario.id == user_id).first()
    if not usuario or not usuario.activo:
        raise HTTPException(status_code=401, detail="CUENTA_ELIMINADA")
    return usuario


# ==============================================================================
# ESQUEMAS PYDANTIC
# ==============================================================================
class RegisterRequest(BaseModel):
    nombre: str
    email: str
    password: str


class LoginRequest(BaseModel):
    email: str
    password: str


class InvitarUsuarioRequest(BaseModel):
    nombre: Optional[str] = ""
    email: str
    password: Optional[str] = ""
    rol: str = "VENDEDOR"


class RepuestoSync(BaseModel):
    id: str
    codigo: str
    nombre: str
    marca_compatible: Optional[str] = ""
    categoria: Optional[str] = "General"
    foto: Optional[str] = None
    precio_compra: float = 0.0
    precio_venta: float = 0.0
    stock_actual: int = 0
    stock_minimo: int = 3
    created_at: Optional[datetime] = None
    updated_at: datetime
    updated_by: Optional[str] = None
    deleted_at: Optional[datetime] = None


class DetalleVentaSync(BaseModel):
    id: str
    venta_id: Optional[str] = None
    repuesto_id: Optional[str] = None
    cantidad: int
    precio_unitario: float
    subtotal: float


class VentaSync(BaseModel):
    id: str
    usuario_id: Optional[str] = None
    cliente_nombre: str = "Mostrador"
    metodo_pago: str = "Efectivo"
    total: float
    estado: str = "COMPLETADA"
    created_at: datetime
    updated_at: datetime
    detalles: List[DetalleVentaSync] = []


class GastoSync(BaseModel):
    id: str
    usuario_id: Optional[str] = None
    categoria: str
    descripcion: str
    monto: float
    metodo_pago: str = "Efectivo"
    created_at: datetime
    updated_at: datetime


class AuditoriaSync(BaseModel):
    id: str
    usuario_id: Optional[str] = None
    tabla_afectada: str
    registro_id: str
    accion: str
    detalle_anterior: Optional[Any] = None
    detalle_nuevo: Optional[Any] = None
    fecha_hora: datetime


class SyncPushPayload(BaseModel):
    repuestos: List[RepuestoSync] = []
    eliminados: List[str] = []
    ventas: List[VentaSync] = []
    gastos: List[GastoSync] = []
    auditoria: List[AuditoriaSync] = []


# ==============================================================================
# ENDPOINTS DE SALUD Y AUTENTICACIÓN
# ==============================================================================
@app.get("/health")
def health():
    return {"status": "ok", "time": datetime.now(timezone.utc).isoformat()}


@app.post("/auth/register")
def register(data: RegisterRequest, db: Session = Depends(get_db)):
    email_norm = data.email.strip().lower()
    if db.query(Usuario).filter(Usuario.email == email_norm).first():
        raise HTTPException(status_code=400, detail="Este correo electrónico ya está registrado.")

    validar_password_segura(data.password)

    negocio = Negocio(nombre=data.nombre.strip() or "Taller de Guadañas")
    db.add(negocio)
    db.flush()

    usuario = Usuario(
        negocio_id=negocio.id,
        negocio_origen_id=negocio.id,
        rol_origen="ADMIN",
        nombre=data.nombre.strip() or email_norm.split("@")[0],
        email=email_norm,
        password_hash=pwd_context.hash(data.password),
        rol="ADMIN",
        activo=True,
    )
    db.add(usuario)
    db.commit()
    db.refresh(usuario)

    return {
        "access_token": crear_token(usuario.id),
        "usuario": serializar_usuario(usuario),
    }


@app.post("/auth/login")
def login(data: LoginRequest, db: Session = Depends(get_db)):
    email_norm = data.email.strip().lower()
    usuario = db.query(Usuario).filter(Usuario.email == email_norm).first()
    if not usuario or not usuario.activo or not pwd_context.verify(data.password, usuario.password_hash):
        raise HTTPException(status_code=401, detail="Correo o contraseña incorrectos.")

    return {
        "access_token": crear_token(usuario.id),
        "usuario": serializar_usuario(usuario),
    }


@app.post("/auth/eliminar-cuenta")
def eliminar_cuenta(
    usuario: Usuario = Depends(obtener_usuario_actual),
    db: Session = Depends(get_db),
):
    neg_id = usuario.negocio_id
    user_id = usuario.id

    otros_usuarios = (
        db.query(Usuario)
        .filter(Usuario.negocio_id == neg_id, Usuario.id != user_id, Usuario.activo == True)
        .count()
    )

    db.delete(usuario)
    db.flush()

    if otros_usuarios == 0:
        ventas_ids = [v.id for v in db.query(Venta.id).filter(Venta.negocio_id == neg_id).all()]
        if ventas_ids:
            db.query(DetalleVenta).filter(DetalleVenta.venta_id.in_(ventas_ids)).delete(synchronize_session=False)
        db.query(Venta).filter(Venta.negocio_id == neg_id).delete(synchronize_session=False)
        db.query(Gasto).filter(Gasto.negocio_id == neg_id).delete(synchronize_session=False)
        db.query(AuditoriaLog).filter(AuditoriaLog.negocio_id == neg_id).delete(synchronize_session=False)
        db.query(Repuesto).filter(Repuesto.negocio_id == neg_id).delete(synchronize_session=False)
        db.query(Negocio).filter(Negocio.id == neg_id).delete(synchronize_session=False)

    db.commit()
    return {"mensaje": "Tu cuenta ha sido eliminada permanentemente."}


# ==============================================================================
# ENDPOINTS DE EQUIPO E INVITACIONES
# ==============================================================================
@app.post("/usuarios")
def invitar_o_crear_usuario(
    data: InvitarUsuarioRequest,
    usuario: Usuario = Depends(obtener_usuario_actual),
    db: Session = Depends(get_db),
):
    if usuario.rol != "ADMIN":
        raise HTTPException(status_code=403, detail="Solo los administradores pueden invitar miembros.")

    rol_destino = "ADMIN" if data.rol == "ADMIN" else "VENDEDOR"
    email_norm = data.email.strip().lower()
    existente = db.query(Usuario).filter(Usuario.email == email_norm).first()

    if existente:
        if existente.negocio_id == usuario.negocio_id:
            existente.rol = rol_destino
            db.commit()
            return {"mensaje": f"El usuario {existente.nombre} ya hace parte de tu equipo. Rol actualizado a {rol_destino}."}

        existente.invitacion_negocio_id = usuario.negocio_id
        existente.invitacion_rol = rol_destino
        existente.invitacion_remitente = usuario.nombre
        db.commit()
        return {
            "mensaje": f"Invitación enviada a {existente.nombre} ({email_norm}). Le aparecerá un aviso en Inicio para aceptar o rechazar."
        }

    if not data.password:
        raise HTTPException(
            status_code=400,
            detail="Este correo no tiene cuenta aún. Escribe una contraseña para crear su cuenta y dejarle la invitación lista.",
        )

    validar_password_segura(data.password)

    neg_propio = Negocio(nombre=data.nombre.strip() or email_norm.split("@")[0])
    db.add(neg_propio)
    db.flush()

    nuevo = Usuario(
        negocio_id=neg_propio.id,
        negocio_origen_id=neg_propio.id,
        rol_origen="ADMIN",
        nombre=data.nombre.strip() or email_norm.split("@")[0],
        email=email_norm,
        password_hash=pwd_context.hash(data.password),
        rol="ADMIN",
        activo=True,
        invitacion_negocio_id=usuario.negocio_id,
        invitacion_rol=rol_destino,
        invitacion_remitente=usuario.nombre,
    )
    db.add(nuevo)
    db.commit()
    return {
        "mensaje": f"Cuenta creada para {nuevo.nombre} con invitación pendiente para unirse como {rol_destino}."
    }


@app.post("/equipo/responder-invitacion")
def responder_invitacion(
    aceptar: bool = Query(...),
    usuario: Usuario = Depends(obtener_usuario_actual),
    db: Session = Depends(get_db),
):
    if not usuario.invitacion_negocio_id:
        raise HTTPException(status_code=400, detail="No tienes invitaciones pendientes.")

    if aceptar:
        if not usuario.negocio_origen_id:
            usuario.negocio_origen_id = usuario.negocio_id
            usuario.rol_origen = usuario.rol
        usuario.negocio_id = usuario.invitacion_negocio_id
        usuario.rol = usuario.invitacion_rol or "VENDEDOR"
        msg = "Te has unido al equipo. Ahora compartes inventario, ventas y gastos."
    else:
        msg = "Has rechazado la invitación."

    usuario.invitacion_negocio_id = None
    usuario.invitacion_rol = None
    usuario.invitacion_remitente = None
    db.commit()
    db.refresh(usuario)

    return {
        "mensaje": msg,
        "access_token": crear_token(usuario.id),
        "usuario": serializar_usuario(usuario),
    }


@app.post("/equipo/salir")
def salir_del_equipo(
    usuario: Usuario = Depends(obtener_usuario_actual),
    db: Session = Depends(get_db),
):
    if not usuario.negocio_origen_id or usuario.negocio_origen_id == usuario.negocio_id:
        raise HTTPException(status_code=400, detail="Actualmente estás en tu propia cuenta principal.")

    usuario.negocio_id = usuario.negocio_origen_id
    usuario.rol = usuario.rol_origen or "ADMIN"
    db.commit()
    db.refresh(usuario)

    return {
        "mensaje": "Has salido del equipo y recuperaste tu espacio personal.",
        "access_token": crear_token(usuario.id),
        "usuario": serializar_usuario(usuario),
    }


# ==============================================================================
# ENDPOINTS DE SINCRONIZACIÓN BIDIRECCIONAL (PUSH & PULL)
# ==============================================================================
@app.post("/sync/push")
def sync_push(
    payload: SyncPushPayload,
    usuario: Usuario = Depends(obtener_usuario_actual),
    db: Session = Depends(get_db),
):
    neg_id = usuario.negocio_id
    procesados = {"repuestos": 0, "eliminados": 0, "ventas": 0, "gastos": 0, "auditoria": 0}

    # 1. Procesa repuestos nuevos o actualizados
    for r in payload.repuestos:
        rep_id = a_uuid(r.id)
        existente = db.query(Repuesto).filter(Repuesto.id == rep_id, Repuesto.negocio_id == neg_id).first()
        if not existente:
            nuevo_rep = Repuesto(
                id=rep_id,
                negocio_id=neg_id,
                codigo=r.codigo.strip().upper(),
                nombre=r.nombre.strip(),
                marca_compatible=r.marca_compatible or "",
                categoria=r.categoria or "General",
                foto=r.foto,
                precio_compra=float(r.precio_compra or 0),
                precio_venta=float(r.precio_venta or 0),
                stock_actual=max(0, int(r.stock_actual or 0)),
                stock_minimo=int(r.stock_minimo or 3),
                created_at=r.created_at or r.updated_at,
                updated_at=r.updated_at,
                updated_by=usuario.id,
                deleted_at=r.deleted_at,
            )
            db.add(nuevo_rep)
            procesados["repuestos"] += 1
        else:
            if r.updated_at >= existente.updated_at:
                existente.codigo = r.codigo.strip().upper()
                existente.nombre = r.nombre.strip()
                existente.marca_compatible = r.marca_compatible or ""
                existente.categoria = r.categoria or "General"
                if r.foto is not None:
                    existente.foto = r.foto
                existente.precio_compra = float(r.precio_compra or 0)
                existente.precio_venta = float(r.precio_venta or 0)
                existente.stock_actual = max(0, int(r.stock_actual or 0))
                existente.stock_minimo = int(r.stock_minimo or 3)
                existente.updated_at = r.updated_at
                existente.deleted_at = r.deleted_at
                procesados["repuestos"] += 1

    db.flush()

    # 2. Procesa repuestos eliminados
    for del_id_str in payload.eliminados:
        try:
            del_uuid = a_uuid(del_id_str)
            rep_del = db.query(Repuesto).filter(Repuesto.id == del_uuid, Repuesto.negocio_id == neg_id).first()
            if rep_del:
                db.query(DetalleVenta).filter(DetalleVenta.repuesto_id == del_uuid).delete(synchronize_session=False)
                db.delete(rep_del)
                procesados["eliminados"] += 1
        except Exception:
            continue

    db.flush()

    # 3. Procesa ventas nuevas o actualizadas (forzando usuario.id autenticado)
    for v in payload.ventas:
        venta_id = a_uuid(v.id)
        venta_existente = db.query(Venta).filter(Venta.id == venta_id, Venta.negocio_id == neg_id).first()
        if not venta_existente:
            nueva_venta = Venta(
                id=venta_id,
                negocio_id=neg_id,
                usuario_id=usuario.id,
                cliente_nombre=v.cliente_nombre or "Mostrador",
                metodo_pago=v.metodo_pago or "Efectivo",
                total=float(v.total or 0),
                estado=v.estado or "COMPLETADA",
                created_at=v.created_at,
                updated_at=v.updated_at,
            )
            db.add(nueva_venta)
            db.flush()

            for d in v.detalles:
                if not d.repuesto_id:
                    continue
                try:
                    rep_det_id = a_uuid(d.repuesto_id)
                except Exception:
                    continue
                rep = db.query(Repuesto).filter(Repuesto.id == rep_det_id, Repuesto.negocio_id == neg_id).first()
                if not rep:
                    continue
                db.add(
                    DetalleVenta(
                        id=a_uuid(d.id),
                        venta_id=venta_id,
                        repuesto_id=rep_det_id,
                        cantidad=int(d.cantidad or 1),
                        precio_unitario=float(d.precio_unitario or 0),
                        subtotal=float(d.subtotal or 0),
                    )
                )
                rep.stock_actual = max(0, rep.stock_actual - int(d.cantidad or 1))
                rep.updated_at = v.updated_at
            procesados["ventas"] += 1
        else:
            if v.updated_at >= venta_existente.updated_at:
                venta_existente.cliente_nombre = v.cliente_nombre or "Mostrador"
                venta_existente.total = float(v.total or 0)
                venta_existente.estado = v.estado or "COMPLETADA"
                venta_existente.metodo_pago = v.metodo_pago or "Efectivo"
                venta_existente.updated_at = v.updated_at
                for d in v.detalles:
                    if not d.repuesto_id:
                        continue
                    try:
                        det_id = a_uuid(d.id)
                        rep_det_id = a_uuid(d.repuesto_id)
                    except Exception:
                        continue
                    det_existente = db.query(DetalleVenta).filter(DetalleVenta.id == det_id).first()
                    if not det_existente:
                        rep = db.query(Repuesto).filter(Repuesto.id == rep_det_id, Repuesto.negocio_id == neg_id).first()
                        if not rep:
                            continue
                        db.add(
                            DetalleVenta(
                                id=det_id,
                                venta_id=venta_id,
                                repuesto_id=rep_det_id,
                                cantidad=int(d.cantidad or 1),
                                precio_unitario=float(d.precio_unitario or 0),
                                subtotal=float(d.subtotal or 0),
                            )
                        )
                        rep.stock_actual = max(0, rep.stock_actual - int(d.cantidad or 1))
                        rep.updated_at = v.updated_at
                    else:
                        det_existente.cantidad = int(d.cantidad or 1)
                        det_existente.precio_unitario = float(d.precio_unitario or 0)
                        det_existente.subtotal = float(d.subtotal or 0)
                procesados["ventas"] += 1

    # 4. Procesa gastos nuevos (forzando usuario.id autenticado)
    for g in payload.gastos:
        gasto_id = a_uuid(g.id)
        if not db.query(Gasto).filter(Gasto.id == gasto_id, Gasto.negocio_id == neg_id).first():
            db.add(
                Gasto(
                    id=gasto_id,
                    negocio_id=neg_id,
                    usuario_id=usuario.id,
                    categoria=g.categoria,
                    descripcion=g.descripcion,
                    monto=float(g.monto or 0),
                    metodo_pago=g.metodo_pago or "Efectivo",
                    created_at=g.created_at,
                    updated_at=g.updated_at,
                )
            )
            procesados["gastos"] += 1

    # 5. Procesa logs de auditoría
    for a in payload.auditoria:
        log_id = a_uuid(a.id)
        if not db.query(AuditoriaLog).filter(AuditoriaLog.id == log_id, AuditoriaLog.negocio_id == neg_id).first():
            db.add(
                AuditoriaLog(
                    id=log_id,
                    negocio_id=neg_id,
                    usuario_id=usuario.id,
                    tabla_afectada=a.tabla_afectada,
                    registro_id=a.registro_id,
                    accion=a.accion,
                    detalle_anterior=a.detalle_anterior,
                    detalle_nuevo=a.detalle_nuevo,
                    fecha_hora=a.fecha_hora,
                )
            )
            procesados["auditoria"] += 1

    db.commit()
    return {"status": "ok", "procesados": procesados}


@app.get("/sync/pull")
def sync_pull(
    usuario: Usuario = Depends(obtener_usuario_actual),
    db: Session = Depends(get_db),
):
    neg_id = usuario.negocio_id

    usuarios = db.query(Usuario).filter(Usuario.negocio_id == neg_id).all()
    repuestos = db.query(Repuesto).filter(Repuesto.negocio_id == neg_id, Repuesto.deleted_at == None).all()
    ventas = db.query(Venta).filter(Venta.negocio_id == neg_id).all()
    gastos = db.query(Gasto).filter(Gasto.negocio_id == neg_id).all()
    auditoria = (
        db.query(AuditoriaLog)
        .filter(AuditoriaLog.negocio_id == neg_id)
        .order_by(AuditoriaLog.fecha_hora.desc())
        .limit(150)
        .all()
    )

    ventas_ids = [v.id for v in ventas]
    detalles_todos = (
        db.query(DetalleVenta).filter(DetalleVenta.venta_id.in_(ventas_ids)).all()
        if ventas_ids
        else []
    )
    detalles_por_venta = {}
    for d in detalles_todos:
        detalles_por_venta.setdefault(str(d.venta_id), []).append(
            {
                "id": str(d.id),
                "venta_id": str(d.venta_id),
                "repuesto_id": str(d.repuesto_id),
                "cantidad": d.cantidad,
                "precio_unitario": d.precio_unitario,
                "subtotal": d.subtotal,
            }
        )

    return {
        "server_time": datetime.now(timezone.utc).isoformat(),
        "usuario_actual": serializar_usuario(usuario),
        "usuarios": [serializar_usuario(u) for u in usuarios],
        "repuestos": [
            {
                "id": str(r.id),
                "codigo": r.codigo,
                "nombre": r.nombre,
                "marca_compatible": r.marca_compatible,
                "categoria": r.categoria,
                "foto": r.foto,
                "precio_compra": r.precio_compra,
                "precio_venta": r.precio_venta,
                "stock_actual": r.stock_actual,
                "stock_minimo": r.stock_minimo,
                "created_at": r.created_at.isoformat() if r.created_at else None,
                "updated_at": r.updated_at.isoformat() if r.updated_at else None,
                "updated_by": str(r.updated_by) if r.updated_by else None,
                "deleted_at": r.deleted_at.isoformat() if r.deleted_at else None,
            }
            for r in repuestos
        ],
        "ventas": [
            {
                "id": str(v.id),
                "usuario_id": str(v.usuario_id),
                "cliente_nombre": v.cliente_nombre,
                "metodo_pago": v.metodo_pago,
                "total": v.total,
                "estado": v.estado,
                "created_at": v.created_at.isoformat(),
                "updated_at": v.updated_at.isoformat(),
                "detalles": detalles_por_venta.get(str(v.id), []),
            }
            for v in ventas
        ],
        "gastos": [
            {
                "id": str(g.id),
                "usuario_id": str(g.usuario_id),
                "categoria": g.categoria,
                "descripcion": g.descripcion,
                "monto": g.monto,
                "metodo_pago": g.metodo_pago,
                "created_at": g.created_at.isoformat(),
                "updated_at": g.updated_at.isoformat(),
            }
            for g in gastos
        ],
        "auditoria": [
            {
                "id": str(a.id),
                "usuario_id": str(a.usuario_id) if a.usuario_id else None,
                "tabla_afectada": a.tabla_afectada,
                "registro_id": a.registro_id,
                "accion": a.accion,
                "detalle_anterior": a.detalle_anterior,
                "detalle_nuevo": a.detalle_nuevo,
                "fecha_hora": a.fecha_hora.isoformat(),
            }
            for a in auditoria
        ],
    }