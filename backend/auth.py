"""
PROPÓSITO DEL ARCHIVO:
Módulo auxiliar de seguridad y autenticación para el backend.
Se encarga de encriptar y verificar contraseñas, generar tokens JWT de acceso (con duración de 30 días
para permitir trabajo offline) y validar los permisos de usuario y rol de Administrador en las rutas protegidas.
"""

import os
from datetime import datetime, timedelta, timezone
from passlib.context import CryptContext
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from sqlalchemy.orm import Session
from database import get_db
from models import Usuario

# Obtiene la clave secreta desde las variables de entorno (usa una por defecto si no está definida)
SECRET_KEY = os.getenv("SECRET_KEY", "clave_temporal_desarrollo")
# Algoritmo criptográfico utilizado para firmar los tokens JWT
ALGORITHM = "HS256"
# Configura el contexto de encriptación de contraseñas usando el algoritmo seguro bcrypt
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
# Define el esquema de seguridad HTTP Bearer para leer el encabezado "Authorization: Bearer <token>"
security = HTTPBearer()

def hash_password(password: str) -> str:
    """Convierte una contraseña en texto plano a un hash encriptado seguro."""
    return pwd_context.hash(password)

def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Compara una contraseña en texto plano con su hash almacenado en la base de datos."""
    return pwd_context.verify(plain_password, hashed_password)

def create_access_token(data: dict) -> str:
    """Genera un token JWT con los datos del usuario y una expiración de 30 días para soporte offline."""
    to_encode = data.copy()
    expire = datetime.now(timezone.utc) + timedelta(days=30)  # Dura 30 días para trabajo offline
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)

def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    db: Session = Depends(get_db)
) -> Usuario:
    """Extrae y decodifica el token JWT de la petición actual para identificar y validar al usuario activo."""
    token = credentials.credentials
    try:
        # Decodifica el token verificando su firma y fecha de expiración
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id = payload.get("sub")
        if not user_id:
            raise HTTPException(status_code=401, detail="Token inválido")
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Token expirado o inválido")

    # Busca el usuario en la base de datos comprobando que su cuenta siga activa
    user = db.query(Usuario).filter(Usuario.id == user_id, Usuario.activo == True).first()
    if not user:
        raise HTTPException(status_code=401, detail="Usuario no encontrado o inactivo")
    return user

def require_admin(current_user: Usuario = Depends(get_current_user)) -> Usuario:
    """Dependencia que restringe el acceso únicamente a usuarios con rol 'ADMIN'."""
    if current_user.rol != "ADMIN":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Solo el Administrador puede realizar esta acción"
        )
    return current_user