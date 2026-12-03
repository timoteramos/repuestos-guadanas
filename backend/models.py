"""
PROPÓSITO DEL ARCHIVO:
Define los modelos relacionales (tablas) de SQLAlchemy de forma modular para la base de datos PostgreSQL.
Incluye la estructura de Usuarios, Repuestos, Ventas, Detalle de Ventas, Gastos y Logs de Auditoría
utilizando tipos nativos de PostgreSQL como UUID y JSONB.
"""

from sqlalchemy import Column, String, Boolean, Integer, Numeric, DateTime, ForeignKey, Text
from sqlalchemy.dialects.postgresql import UUID, JSONB
from database import Base

class Usuario(Base):
    """Tabla de usuarios del sistema (Administradores y Vendedores)."""
    __tablename__ = "usuarios"
    id = Column(UUID(as_uuid=True), primary_key=True)
    negocio_id = Column(UUID(as_uuid=True), nullable=True)
    nombre = Column(String(100), nullable=False)
    email = Column(String(120), unique=True, nullable=False)
    password_hash = Column(Text, nullable=False)
    rol = Column(String(20), nullable=False)  # 'ADMIN' o 'VENDEDOR'
    activo = Column(Boolean, default=True)
    updated_at = Column(DateTime(timezone=True), nullable=False)

class Repuesto(Base):
    """Tabla de catálogo e inventario de repuestos."""
    __tablename__ = "repuestos"
    id = Column(UUID(as_uuid=True), primary_key=True)
    negocio_id = Column(UUID(as_uuid=True), nullable=True)
    codigo = Column(String(50), nullable=False)
    nombre = Column(String(150), nullable=False)
    marca_compatible = Column(String(100))
    categoria = Column(String(50), default="General")
    foto = Column(Text, nullable=True)
    precio_compra = Column(Numeric(12, 2), nullable=False, default=0)
    precio_venta = Column(Numeric(12, 2), nullable=False)
    stock_actual = Column(Integer, nullable=False, default=0)
    stock_minimo = Column(Integer, nullable=False, default=3)
    created_at = Column(DateTime(timezone=True), nullable=True)
    updated_at = Column(DateTime(timezone=True), nullable=False)
    updated_by = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"))
    deleted_at = Column(DateTime(timezone=True), nullable=True)

class Venta(Base):
    """Tabla maestra de ventas realizadas o pendientes de cobro."""
    __tablename__ = "ventas"
    id = Column(UUID(as_uuid=True), primary_key=True)
    negocio_id = Column(UUID(as_uuid=True), nullable=True)
    usuario_id = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    cliente_nombre = Column(String(100), default="Mostrador")
    metodo_pago = Column(String(30), nullable=False)
    total = Column(Numeric(12, 2), nullable=False)
    estado = Column(String(20), default="COMPLETADA")
    created_at = Column(DateTime(timezone=True), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False)

class DetalleVenta(Base):
    """Tabla de productos vendidos dentro de cada factura o venta."""
    __tablename__ = "detalle_ventas"
    id = Column(UUID(as_uuid=True), primary_key=True)
    venta_id = Column(UUID(as_uuid=True), ForeignKey("ventas.id", ondelete="CASCADE"), nullable=False)
    repuesto_id = Column(UUID(as_uuid=True), ForeignKey("repuestos.id"), nullable=False)
    cantidad = Column(Integer, nullable=False)
    precio_unitario = Column(Numeric(12, 2), nullable=False)
    subtotal = Column(Numeric(12, 2), nullable=False)

class Gasto(Base):
    """Tabla de egresos y gastos operativos registrados por el taller."""
    __tablename__ = "gastos"
    id = Column(UUID(as_uuid=True), primary_key=True)
    negocio_id = Column(UUID(as_uuid=True), nullable=True)
    usuario_id = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    categoria = Column(String(50), nullable=False)
    descripcion = Column(String(255), nullable=False)
    monto = Column(Numeric(12, 2), nullable=False)
    metodo_pago = Column(String(30), default="Efectivo")
    created_at = Column(DateTime(timezone=True), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False)

class AuditoriaLog(Base):
    """Tabla de bitácora que guarda el historial de cambios en formato JSONB."""
    __tablename__ = "auditoria_logs"
    id = Column(UUID(as_uuid=True), primary_key=True)
    negocio_id = Column(UUID(as_uuid=True), nullable=True)
    usuario_id = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    tabla_afectada = Column(String(50), nullable=False)
    registro_id = Column(UUID(as_uuid=True), nullable=False)
    accion = Column(String(50), nullable=False)
    detalle_anterior = Column(JSONB, nullable=True)
    detalle_nuevo = Column(JSONB, nullable=True)
    fecha_hora = Column(DateTime(timezone=True), nullable=False)