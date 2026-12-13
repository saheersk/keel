from fastapi import APIRouter, Depends

from ..db import get_db
from ..deps import current_user
from ..models import CartItems, Carts, Products
from ..services import pricing

router = APIRouter(prefix="/api/cart")


@router.get("")
def get_cart(user=Depends(current_user), db=Depends(get_db)):
    cart = db.query(Carts).filter_by(user_id=user.id).first()
    items = db.query(CartItems).filter_by(cart_id=cart.id).all()
    for item in items:
        item.product = db.query(Products).get(item.product_id)
    return {"items": items, "total": pricing.total(items)}


@router.post("/items")
def add_item(body: dict, user=Depends(current_user), db=Depends(get_db)):
    db.add(CartItems(**body))
    db.commit()


@router.delete("/items/{item_id}")
def remove_item(item_id: int, user=Depends(current_user), db=Depends(get_db)):
    db.query(CartItems).filter_by(id=item_id).delete()
    db.commit()


@router.post("/coupon")
def apply_coupon(body: dict, user=Depends(current_user), db=Depends(get_db)):
    return pricing.apply_coupon(db, body["code"], body["amount"])
