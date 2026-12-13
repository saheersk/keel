from fastapi import APIRouter, Depends

from ..db import get_db
from ..deps import current_user
from ..models import Reviews

router = APIRouter(prefix="/api/reviews")


@router.get("/{product_id}")
def product_reviews(product_id: int, db=Depends(get_db)):
    return db.query(Reviews).filter_by(product_id=product_id).all()


@router.post("")
def post_review(body: dict, user=Depends(current_user), db=Depends(get_db)):
    db.add(Reviews(**body))
    db.commit()
