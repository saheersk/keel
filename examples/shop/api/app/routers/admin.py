from fastapi import APIRouter, Depends

from ..db import get_db
from ..deps import require_admin
from ..models import AuditLog, Orders, Users
from ..services import inventory

router = APIRouter(prefix="/api/admin")


@router.get("/orders")
def all_orders(admin=Depends(require_admin), db=Depends(get_db)):
    return db.query(Orders).all()


@router.get("/users")
def all_users(db=Depends(get_db)):
    return db.query(Users).all()


@router.get("/low-stock")
def low_stock(admin=Depends(require_admin), db=Depends(get_db)):
    return inventory.low_stock(db)


@router.get("/audit")
def audit(admin=Depends(require_admin), db=Depends(get_db)):
    return db.query(AuditLog).all()
