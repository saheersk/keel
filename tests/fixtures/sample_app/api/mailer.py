import smtplib


def send_receipt(email: str) -> None:
    """Email the customer a receipt."""
    smtplib.SMTP("localhost").sendmail("shop", email, "thanks")
