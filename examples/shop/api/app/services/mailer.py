import smtplib


def send(to, subject, body):
    with smtplib.SMTP("smtp.example.com") as s:
        s.sendmail("shop@example.com", [to], f"Subject: {subject}\n\n{body}")


def order_confirmation(user, order):
    send(user.email, "Your order", f"Order {order.id} is confirmed")


def shipping_update(user, shipment):
    send(user.email, "On its way", f"Tracking {shipment.tracking}")
