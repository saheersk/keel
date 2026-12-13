# Contributing

## Setup

```bash
pip install -e ".[dev]"
npm install
pytest && ruff check .
```

## Branches

- `main` holds released versions. Only release PRs from `dev` land here, each tagged.
- `dev` is where work comes together. Open feature PRs against `dev`.
- Name branches `feat/…`, `fix/…`, `docs/…`, `chore/…`.

## Commits

One logical change per commit, written as `type(scope): what it does` in the imperative, for example `feat(terminal): show breaking points after each commit`. Types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`. Every commit should pass `pytest`.

## Pull requests

Say what changes for a user, how you tested it, and paste `keel status` for the branch. Keep PRs small enough to review in one sitting. Merge with a merge commit so the feature's history stays readable.

## Privacy

Never commit maps of real projects (`maps/`, `.keel/`): they contain source code. Tests use `tests/fixtures/sample_app` only. Owners are recorded by name, never by email.

## Adding a language or framework

Add an extractor under `keel/analyzers/` that returns `{"nodes", "edges", "tests", "parseErrors"}` in the format in [docs/architecture.md](docs/architecture.md), extend the sample app with a small example, and add tests.
