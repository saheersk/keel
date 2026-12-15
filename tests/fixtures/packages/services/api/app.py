import requests
import yaml


def prices():
    return yaml.safe_load(requests.get("https://example.com/prices.yaml", timeout=5).text)
