from fastapi import Depends, HTTPException

from .db import get_db
from .models import Sessions, Users


def current_user(token: str, db=Depends(get_db)):
    session = db.query(Sessions).filter_by(token=token).first()
    if not session:
        raise HTTPException(401)
    return db.query(Users).get(session.user_id)


def require_admin(user=Depends(current_user)):
    if not user.is_admin:
        raise HTTPException(403)
    return user
