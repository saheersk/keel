from ..models import Inventory, Products


def reserve(db, items):
    for item in items:
        stock = db.query(Inventory).filter_by(product_id=item.product_id).first()
        stock.reserved += item.qty
    db.commit()


def release(db, items):
    for item in items:
        stock = db.query(Inventory).filter_by(product_id=item.product_id).first()
        stock.reserved -= item.qty
    db.commit()


def low_stock(db):
    return db.query(Products).join(Inventory).filter(Inventory.count < 5).all()
