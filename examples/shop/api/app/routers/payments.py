from fastapi import APIRouter, Depends

from ..db import get_db
from ..deps import require_admin
from ..models import Payments
from ..services import payments

router = APIRouter(prefix="/api/payments")


@router.post("/{payment_id}/refund")
def refund(payment_id: int, admin=Depends(require_admin), db=Depends(get_db)):
    payments.refund(db, db.query(Payments).get(payment_id))


@router.post("/webhook")
def stripe_webhook(body: dict, db=Depends(get_db)):
    p = db.query(Payments).filter_by(ref=body["id"]).first()
    p.status = body["status"]
    db.commit()
