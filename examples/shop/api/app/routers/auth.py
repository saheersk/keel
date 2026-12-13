from fastapi import APIRouter, Depends

from ..db import get_db
from ..deps import current_user
from ..models import Sessions, Users

router = APIRouter(prefix="/api/auth")


@router.post("/login")
def login(body: dict, db=Depends(get_db)):
    user = db.query(Users).filter_by(email=body["email"]).first()
    db.add(Sessions(user_id=user.id))
    db.commit()
    return {"ok": True}


@router.post("/logout")
def logout(user=Depends(current_user), db=Depends(get_db)):
    db.query(Sessions).filter_by(user_id=user.id).delete()
    db.commit()


@router.post("/signup")
def signup(body: dict, db=Depends(get_db)):
    db.add(Users(email=body["email"]))
    db.commit()
