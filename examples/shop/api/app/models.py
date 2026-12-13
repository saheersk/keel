from sqlalchemy import Column, Integer, String, ForeignKey, Numeric
from .db import Base

class Users(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True)

class Sessions(Base):
    __tablename__ = "sessions"
    id = Column(Integer, primary_key=True)

class Products(Base):
    __tablename__ = "products"
    id = Column(Integer, primary_key=True)

class Categories(Base):
    __tablename__ = "categories"
    id = Column(Integer, primary_key=True)

class Inventory(Base):
    __tablename__ = "inventory"
    id = Column(Integer, primary_key=True)

class Carts(Base):
    __tablename__ = "carts"
    id = Column(Integer, primary_key=True)

class CartItems(Base):
    __tablename__ = "cart_items"
    id = Column(Integer, primary_key=True)

class Orders(Base):
    __tablename__ = "orders"
    id = Column(Integer, primary_key=True)

class OrderItems(Base):
    __tablename__ = "order_items"
    id = Column(Integer, primary_key=True)

class Payments(Base):
    __tablename__ = "payments"
    id = Column(Integer, primary_key=True)

class Refunds(Base):
    __tablename__ = "refunds"
    id = Column(Integer, primary_key=True)

class Reviews(Base):
    __tablename__ = "reviews"
    id = Column(Integer, primary_key=True)

class Addresses(Base):
    __tablename__ = "addresses"
    id = Column(Integer, primary_key=True)

class Coupons(Base):
    __tablename__ = "coupons"
    id = Column(Integer, primary_key=True)

class Shipments(Base):
    __tablename__ = "shipments"
    id = Column(Integer, primary_key=True)

class AuditLog(Base):
    __tablename__ = "audit_log"
    id = Column(Integer, primary_key=True)
