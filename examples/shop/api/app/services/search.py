import httpx


def search_products(q):
    return httpx.get("https://search.example.com/products", params={"q": q}).json()
