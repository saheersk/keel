from fastapi import APIRouter, Depends

from ..db import get_db
from ..deps import current_user
from ..jobs import send_receipt
from ..models import AuditLog, CartItems, OrderItems, Orders
from ..queue import enqueue
from ..services import inventory, payments, pricing

router = APIRouter(prefix="/api/orders")


@router.get("")
def list_orders(user=Depends(current_user), db=Depends(get_db)):
    orders = db.query(Orders).filter_by(user_id=user.id).all()
    for o in orders:
        o.items = db.query(OrderItems).filter_by(order_id=o.id).all()
    return orders


@router.post("/checkout")
def checkout(body: dict, user=Depends(current_user), db=Depends(get_db)):
    items = db.query(CartItems).filter_by(cart_id=body["cart_id"]).all()
    inventory.reserve(db, items)
    order = Orders(user_id=user.id, total=pricing.total(items))
    db.add(order)
    for item in items:
        db.add(OrderItems(order_id=order.id, product_id=item.product_id))
    db.add(AuditLog(action="checkout"))
    db.commit()
    payments.charge(db, order, body["card"])
    enqueue(send_receipt, user, order)
    return order


@router.get("/{order_id}")
def get_order(order_id: int, user=Depends(current_user), db=Depends(get_db)):
    return db.query(Orders).get(order_id)


@router.post("/{order_id}/cancel")
def cancel_order(order_id: int, user=Depends(current_user), db=Depends(get_db)):
    order = db.query(Orders).get(order_id)
    items = db.query(OrderItems).filter_by(order_id=order.id).all()
    inventory.release(db, items)
    order.status = "cancelled"
    db.commit()
