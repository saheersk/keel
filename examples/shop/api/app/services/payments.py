import httpx
from ..models import Payments, Refunds, Orders


def charge(db, order, card_token):
    r = httpx.post("https://api.stripe.com/v1/charges", data={"amount": order.total, "source": card_token})
    db.add(Payments(order_id=order.id, ref=r.json()["id"]))
    db.commit()
    return r.json()


def refund(db, payment):
    httpx.post("https://api.stripe.com/v1/refunds", data={"charge": payment.ref})
    db.add(Refunds(payment_id=payment.id))
    db.commit()
