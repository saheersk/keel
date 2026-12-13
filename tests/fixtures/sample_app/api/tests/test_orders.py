from fastapi.testclient import TestClient

from api.main import app

client = TestClient(app)


def test_list_orders():
    assert client.get("/api/orders").status_code == 200


def test_create_order():
    assert client.post("/api/orders", json={}).status_code == 200
