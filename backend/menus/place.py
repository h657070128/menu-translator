import json
import logging
import urllib.parse
import urllib.request

from .http import urlopen

logger = logging.getLogger(__name__)


def reverse_place(lat, lng):
    query = urllib.parse.urlencode({
        "lat": f"{lat:.6f}",
        "lon": f"{lng:.6f}",
        "format": "jsonv2",
        "accept-language": "uz,en",
        "zoom": 18,
    })
    request = urllib.request.Request(
        "https://nominatim.openstreetmap.org/reverse?" + query,
        headers={"User-Agent": "menu-translator/1.0"},
    )
    with urlopen(request, timeout=8) as response:
        data = json.load(response)
    address = data.get("address") or {}
    for key in ("amenity", "restaurant", "cafe", "shop", "tourism", "building", "road", "suburb", "city", "town", "village"):
        value = address.get(key)
        if isinstance(value, str) and value.strip():
            logger.info("place reverse resolved key=%s", key)
            return value.strip()[:255]
    name = data.get("name") or data.get("display_name")
    if isinstance(name, str) and name.strip():
        logger.info("place reverse resolved display name")
        return name.split(",")[0].strip()[:255]
    logger.warning("place reverse returned no usable name")
    return None
