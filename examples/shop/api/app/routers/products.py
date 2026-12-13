from fastapi import APIRouter, Depends

from ..db import get_db
from ..deps import require_admin
from ..models import Categories, Inventory, Products, Reviews
from ..services import search

router = APIRouter(prefix="/api/products")


@router.get("")
def list_products(db=Depends(get_db)):
    products = db.query(Products).all()
    for p in products:
        p.rating = db.query(Reviews).filter_by(product_id=p.id).count()
    return products


@router.get("/search")
def search_products(q: str):
    return search.search_products(q)


@router.get("/{product_id}")
def get_product(product_id: int, db=Depends(get_db)):
    return db.query(Products).get(product_id)


@router.get("/categories")
def categories(db=Depends(get_db)):
    return db.query(Categories).all()


@router.post("")
def create_product(body: dict, admin=Depends(require_admin), db=Depends(get_db)):
    db.add(Products(**body))
    db.add(Inventory(product_id=body["id"]))
    db.commit()


@router.delete("/{product_id}")
def delete_product(product_id: int, db=Depends(get_db)):
    db.query(Products).filter_by(id=product_id).delete()
    db.commit()
