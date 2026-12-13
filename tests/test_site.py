from keel import site


def test_site_writes_viewer_and_data(built, tmp_path):
    site.write(built, tmp_path / "out")
    assert (tmp_path / "out" / "index.html").exists()
    data = (tmp_path / "out" / "graph.js").read_text()
    assert data.startswith("window.KEEL")
