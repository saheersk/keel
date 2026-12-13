from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def test_list_orders():
    assert client.get("/api/orders").status_code in (200, 401)


def test_checkout():
    assert client.post("/api/orders/checkout", json={"cart_id": 1, "card": "tok"}).status_code in (200, 401)


def test_login():
    assert client.post("/api/auth/login", json={"email": "a@example.com"}).status_code == 200
