"""keel compare: is a production problem fixed in uat, and what is new there."""

import subprocess

from keel import compare, pipeline


def git(repo, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=repo, check=True, capture_output=True)


PROD = """const router = express.Router();
router.post('/login', async (req, res) => res.json(await db.query(`SELECT * FROM users WHERE email = '${req.body.email}'`)));
router.get('/run', verifyToken, async (req, res) => res.json(eval(req.query.code)));
module.exports = router;"""

# uat: the SQL injection is fixed (bound parameter), eval is still there (moved down a line), and a new SSRF appears
UAT = """const router = express.Router();
router.post('/login', async (req, res) => res.json(await db.query('SELECT * FROM users WHERE email = ?', [req.body.email])));

router.get('/run', verifyToken, async (req, res) => res.json(eval(req.query.code)));
router.post('/hook', verifyToken, async (req, res) => res.json(await axios.get(req.body.url, { timeout: 1000 })));
module.exports = router;"""


def test_compare_branches(tmp_path):
    repo = tmp_path / "app"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "production")
    (repo / "r.js").write_text(PROD)
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "prod")
    git(repo, "checkout", "-qb", "uat")
    (repo / "r.js").write_text(UAT)
    git(repo, "commit", "-qam", "uat")

    maps = [compare.load("production", repo), compare.load("uat", repo)]
    assert [n for n, _ in maps] == ["production", "uat"]
    result = compare.compare(maps)
    env = result["envs"][0]
    by_id = {f["id"]: f for f in maps[0][1]["findings"]}
    assert {by_id[i]["rule"] for i in env["fixed"]} >= {"security.sql-injection"}
    assert "security.eval" in {by_id[i]["rule"] for i in env["open"]}  # moved a line: still the same problem
    assert "security.ssrf" in {f["rule"] for f in env["new"]}
    assert env["endpointsAdded"] == ["POST /hook"]
    text = compare.render("production", maps[0][1], result)
    assert "production → uat" in text and "NEW IN UAT" in text


def test_compare_saved_maps(tmp_path):
    a = tmp_path / "a"
    a.mkdir()
    (a / "r.js").write_text(PROD)
    g = pipeline.build(a)
    from keel import site

    site.write(g, tmp_path / "prod-map")
    name, loaded = compare.load(f"prod={tmp_path / 'prod-map'}", tmp_path)
    assert name == "prod" and len(loaded["findings"]) == len(g["findings"])
