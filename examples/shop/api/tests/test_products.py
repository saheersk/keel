from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def test_products():
    assert client.get("/api/products").status_code == 200


def test_cart():
    assert client.get("/api/cart").status_code in (200, 401)
