"""Shared fixtures: the sample app as a folder, and as a git repository with two commits."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from keel.analyzers import analyze_tree
from keel.analyzers.typescript import node_binary

SAMPLE = Path(__file__).parent / "fixtures" / "sample_app"
needs_node = pytest.mark.skipif(node_binary() is None, reason="Node.js is needed for the TypeScript analyzer")
GIT_ENV = {"GIT_AUTHOR_NAME": "Test Author", "GIT_AUTHOR_EMAIL": "author@example.invalid",
           "GIT_COMMITTER_NAME": "Test Author", "GIT_COMMITTER_EMAIL": "author@example.invalid"}


def git(repo: Path, *args: str) -> str:
    import os
    env = {**os.environ, **GIT_ENV}
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True, env=env).stdout.strip()


@pytest.fixture(scope="session")
def analysis() -> dict:
    """The raw analysis of the sample app (nodes keyed by id)."""
    return analyze_tree(SAMPLE)


@pytest.fixture
def sample_copy(tmp_path) -> Path:
    dest = tmp_path / "sample_app"
    shutil.copytree(SAMPLE, dest)
    return dest


@pytest.fixture
def sample_repo(sample_copy) -> Path:
    """The sample app with two commits: the second changes create_order and adds a call to a missing endpoint."""
    repo = sample_copy
    git(repo, "init", "-q", "-b", "main")
    useorders = repo / "web/src/lib/useOrders.ts"
    full = useorders.read_text()
    useorders.write_text(full.split("export function archiveOrder")[0])
    pages = repo / "web/src/pages/Orders.tsx"
    page = pages.read_text()
    pages.write_text(page.replace("import { archiveOrder, placeOrder }", "import { placeOrder }").replace(
        '      <button onClick={() => archiveOrder(1)}>Archive</button>\n', ""))
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "first")
    useorders.write_text(full)
    pages.write_text(page)
    orders = repo / "api/routers/orders.py"
    orders.write_text(orders.read_text().replace('enqueue("send_receipt", {"order": 1})', 'enqueue("send_receipt", {"order": 2})'))
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "second")
    return repo


@pytest.fixture
def built(sample_repo) -> dict:
    """The full pipeline over the last commit of the sample repository."""
    from keel import pipeline
    return pipeline.build(sample_repo, "HEAD~1", "HEAD")


@pytest.fixture(autouse=True, scope="session")
def _private_cache(tmp_path_factory):
    """Tests use their own cache folder, never the user's ~/.cache/keel."""
    import os
    os.environ["KEEL_CACHE"] = str(tmp_path_factory.mktemp("keel-cache"))
