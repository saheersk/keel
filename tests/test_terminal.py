from keel import pipeline, terminal


def test_terminal_view_shows_floors_and_breaking_points(built):
    out = terminal.render(built, color=False, width=100)
    for floor in ("SCREENS", "API", "SERVER LOGIC", "DATA"):
        assert floor in out
    assert "RE-RUN THESE TESTS" in out
    assert "\x1b[" not in out


def test_terminal_full_view(sample_repo):
    out = terminal.render(pipeline.build(sample_repo), full=True, color=False, width=100)
    assert "ISSUES" in out and "TESTS" in out


def test_terminal_colour_is_ansi(built):
    assert "\x1b[" in terminal.render(built, color=True, width=100)
