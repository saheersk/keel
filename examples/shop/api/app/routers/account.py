from fastapi import APIRouter, Depends

from ..db import get_db
from ..deps import current_user
from ..models import Addresses, Users

router = APIRouter(prefix="/api/account")


@router.get("")
def me(user=Depends(current_user)):
    return user


@router.get("/addresses")
def addresses(user=Depends(current_user), db=Depends(get_db)):
    return db.query(Addresses).filter_by(user_id=user.id).all()


@router.post("/addresses")
def add_address(body: dict, user=Depends(current_user), db=Depends(get_db)):
    db.add(Addresses(**body))
    db.commit()


@router.delete("")
def delete_account(user=Depends(current_user), db=Depends(get_db)):
    db.query(Users).filter_by(id=user.id).delete()
    db.commit()
