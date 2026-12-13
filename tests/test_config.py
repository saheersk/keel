import copy
import json

from keel import config


def test_missing_and_invalid_config(tmp_path, capsys):
    assert config.load(tmp_path) == {}
    (tmp_path / "keel.json").write_text("{not json")
    assert config.load(tmp_path) == {}
    assert "not valid JSON" in capsys.readouterr().err


def test_apply_excludes_adds_edges_and_notes(analysis):
    a = copy.deepcopy(analysis)
    config.apply(a, {
        "exclude": ["api/mailer.py"],
        "edges": {"add": [{"source": "py:api.routers.orders.worker_send_receipt", "target": "job:send_receipt", "kind": "runs"}],
                  "remove": [{"source": "py:api.routers.orders.create_order", "target": "py:api.queue.enqueue"}]},
        "notes": {"ep:GET /api/orders": "Main list screen"},
    })
    assert "py:api.mailer.send_receipt" not in a["nodes"]
    assert not any(e["target"] == "py:api.mailer.send_receipt" for e in a["edges"])
    assert any(e.get("manual") and e["kind"] == "runs" for e in a["edges"])
    assert not any(e["source"] == "py:api.routers.orders.create_order" and e["target"] == "py:api.queue.enqueue" for e in a["edges"])
    assert a["nodes"]["ep:GET /api/orders"]["note"] == "Main list screen"


def test_starter_is_valid_json():
    assert json.loads(json.dumps(config.STARTER))["ui"]["defaultTab"] == "brief"
