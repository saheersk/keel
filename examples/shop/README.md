# Example shop

A small FastAPI + React shop used to demo keel. It does not run: it exists to be mapped. It has a few problems on purpose (a delete without a sign-in check, lists that query the database once per row, untested payment endpoints).

```bash
keel analyze examples/shop --serve
```
