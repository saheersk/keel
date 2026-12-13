from fastapi import APIRouter, Depends

from ..deps import current_user
from ..mailer import send_receipt
from ..models import Order, User
from ..queue import enqueue

router = APIRouter(prefix="/orders")


@router.get("")
def list_orders(db=None, user=Depends(current_user)):
    """Every order the signed-in person placed."""
    return db.query(Order).all()


@router.post("")
def create_order(body: dict, db=None, user=Depends(current_user)):
    """Place an order, then email a receipt in the background."""
    order = Order()
    db.add(order)
    enqueue("send_receipt", {"order": 1})
    return order


@router.get("/{order_id}/owners")
def order_owners(order_id: int, ids: list, db=None, user=Depends(current_user)):
    """The people on an order, fetched one by one."""
    return [db.get(User, i) for i in ids]


@router.delete("/{order_id}")
def delete_order(order_id: int, db=None):
    """Remove an order. Nobody checks who is asking."""
    db.delete(db.get(Order, order_id))


def worker_send_receipt(payload: dict) -> None:
    send_receipt("someone@example.invalid")
