import json
import logging
import time
import urllib.request

logger = logging.getLogger(__name__)

_cache = None
_fetched_at = 0


def latest():
    global _cache, _fetched_at
    if _cache and time.time() - _fetched_at < 30 * 60:
        return _cache
    for load in (_from_er_api, _from_currency_api, _from_er_api):
        try:
            _cache = load()
            _fetched_at = time.time()
            logger.info("fx fetched source=%s", _cache.get("source"))
            return _cache
        except Exception:
            logger.warning("fx source failed")
            continue
    logger.warning("fx unavailable")
    return _cache


def _from_er_api():
    with urllib.request.urlopen("https://open.er-api.com/v6/latest/CNY", timeout=8) as response:
        data = json.load(response)
    rates = data.get("rates") or {}
    if data.get("result") != "success" or not rates.get("UZS"):
        raise RuntimeError("FX_UNAVAILABLE")
    return {
        "asOf": data.get("time_last_update_utc"),
        "source": "open.er-api.com",
        "perCny": {code: rates[code] for code in ("UZS", "USD", "EUR", "GBP", "JPY") if code in rates},
    }


def _from_currency_api():
    url = "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/cny.min.json"
    with urllib.request.urlopen(url, timeout=8) as response:
        data = json.load(response)
    per_cny = data.get("cny") or {}
    if not per_cny.get("uzs"):
        raise RuntimeError("FX_UNAVAILABLE")
    rates = {code.upper(): value for code, value in per_cny.items()}
    return {
        "asOf": data.get("date"),
        "source": "currency-api",
        "perCny": {code: rates[code] for code in ("UZS", "USD", "EUR", "GBP", "JPY") if code in rates},
    }
