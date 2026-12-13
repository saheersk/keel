"""Tables for the sample shop."""


class Base:
    pass


class User(Base):
    __tablename__ = "users"


class Order(Base):
    __tablename__ = "orders"
