from fastapi import FastAPI
from .routers import auth, products, cart, orders, payments, reviews, account, shipping, admin

app = FastAPI()
app.include_router(auth.router)
app.include_router(products.router)
app.include_router(cart.router)
app.include_router(orders.router)
app.include_router(payments.router)
app.include_router(reviews.router)
app.include_router(account.router)
app.include_router(shipping.router)
app.include_router(admin.router)
