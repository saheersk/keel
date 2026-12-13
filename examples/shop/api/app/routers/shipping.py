from fastapi import APIRouter, Depends

from ..db import get_db
from ..deps import current_user, require_admin
from ..models import Orders, Shipments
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
