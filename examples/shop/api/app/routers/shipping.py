from fastapi import APIRouter, Depends
from ..db import get_db
from ..models import Shipments, Orders
from ..deps import require_admin, current_user
from ..services import mailer

router = APIRouter(prefix="/api/shipping")


@router.post("/{order_id}/ship")
def ship(order_id: int, admin=Depends(require_admin), db=Depends(get_db)):
    order = db.query(Orders).get(order_id)
    shipment = Shipments(order_id=order.id)
    db.add(shipment)
    db.commit()
    mailer.shipping_update(order.user, shipment)


@router.get("/{order_id}")
def track(order_id: int, user=Depends(current_user), db=Depends(get_db)):
    return db.query(Shipments).filter_by(order_id=order_id).first()
