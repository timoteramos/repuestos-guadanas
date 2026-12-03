"""
PROPÓSITO DEL ARCHIVO:
Configura la conexión a la base de datos mediante SQLAlchemy.
Carga las variables de entorno, corrige el formato de la URL si viene como 'postgres://',
crea el motor de conexión (engine), la fábrica de sesiones (SessionLocal) y la clase base (Base)
de la cual heredan los modelos de tablas.
"""

import os
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker, declarative_base
from dotenv import load_dotenv

# Carga las variables definidas en el archivo .env al entorno del sistema
load_dotenv()

# Lee la cadena de conexión a la base de datos
DATABASE_URL = os.getenv("DATABASE_URL")

# SQLAlchemy requiere el prefijo 'postgresql://' en lugar de 'postgres://'
if DATABASE_URL and DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)

# Crea el motor de base de datos; pool_pre_ping=True verifica que la conexión esté viva antes de usarla
engine = create_engine(DATABASE_URL, pool_pre_ping=True)
# Crea la clase generadora de sesiones de base de datos sin autocommit automático
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
# Clase base declarativa para definir las tablas como clases de Python
Base = declarative_base()

def get_db():
    """Generador de dependencia para FastAPI que abre una sesión de BD por petición y la cierra al finalizar."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()