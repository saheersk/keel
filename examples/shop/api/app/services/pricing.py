from ..models import Coupons


def total(items):
    return sum(i.price * i.qty for i in items)


def apply_coupon(db, code, amount):
    coupon = db.query(Coupons).filter_by(code=code).first()
    if not coupon:
        return amount
    return amount * (100 - coupon.percent) / 100
