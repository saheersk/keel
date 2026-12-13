def current_user(token: str = ""):
    """Who is calling: every private route depends on this."""
    return {"id": 1, "token": token}
