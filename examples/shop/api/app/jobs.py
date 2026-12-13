from .db import SessionLocal
from .services import inventory, mailer


def send_receipt(user, order):
    mailer.order_confirmation(user, order)


def nightly_stock_report():
    db = SessionLocal()
    for p in inventory.low_stock(db):
        mailer.send("ops@example.com", "Low stock", p.name)
