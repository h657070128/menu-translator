import io
import logging
import threading

from PIL import Image

from .locate import locate_dishes

logger = logging.getLogger(__name__)

_locks = {}
_locks_guard = threading.Lock()
_images = {}
_crops = {}
_thumbs = {}


def _lock_for(record_id):
    with _locks_guard:
        return _locks.setdefault(record_id, threading.Lock())


def image_bytes(record):
    cached = _images.get(record.pk)
    if cached is not None:
        return cached
    data = bytes(record.image or b"")
    _images[record.pk] = data
    return data


def thumbnail_jpeg(record):
    cached = _thumbs.get(record.pk)
    if cached is not None:
        return cached
    image = Image.open(io.BytesIO(image_bytes(record))).convert("RGB")
    image.thumbnail((96, 96))
    output = io.BytesIO()
    image.save(output, format="JPEG", quality=70)
    data = output.getvalue()
    _thumbs[record.pk] = data
    return data


def crops_ready(result):
    items = (result or {}).get("items") or []
    return bool((result or {}).get("crops_ready")) or (items and all(isinstance(item.get("crop"), dict) for item in items))


def ensure_crops(record):
    result = record.result or {}
    items = result.get("items") or []
    if not items or not record.image:
        return result
    if crops_ready(result):
        if not result.get("crops_ready"):
            record.result = {**result, "crops_ready": True}
            record.save(update_fields=["result"])
            return record.result
        return result
    with _lock_for(record.pk):
        record.refresh_from_db(fields=["result", "image"])
        result = record.result or {}
        items = result.get("items") or []
        if crops_ready(result):
            return result
        logger.info("crops locate start record=%s dishes=%s", record.pk, len(items))
        try:
            boxes = locate_dishes(image_bytes(record), items)
        except Exception:
            logger.exception("crops locate failed record=%s", record.pk)
            boxes = {}
        logger.info("crops locate done record=%s boxes=%s", record.pk, len(boxes))
        updated = []
        for item in items:
            box = boxes.get(item.get("dish_id"))
            updated.append({**item, "crop": box} if box else item)
        record.result = {**result, "items": updated, "crops_ready": True}
        record.save(update_fields=["result"])
        warm_crops(record)
        return record.result


def crop_jpeg(image_bytes_, box, max_side=None):
    image = Image.open(io.BytesIO(image_bytes_)).convert("RGB")
    width, height = image.size
    left = int(box["x"] * width)
    top = int(box["y"] * height)
    right = int((box["x"] + box["w"]) * width)
    bottom = int((box["y"] + box["h"]) * height)
    crop = image.crop((left, top, max(right, left + 1), max(bottom, top + 1)))
    if max_side:
        crop.thumbnail((max_side, max_side))
    output = io.BytesIO()
    crop.save(output, format="JPEG", quality=82)
    return output.getvalue()


def cached_crop(record, dish_id, box, full=False):
    key = (record.pk, dish_id, bool(full))
    cached = _crops.get(key)
    if cached is not None:
        return cached
    data = crop_jpeg(image_bytes(record), box, None if full else 240)
    _crops[key] = data
    return data


def warm_crops(record):
    result = record.result or {}
    for item in result.get("items") or []:
        box = item.get("crop")
        dish_id = item.get("dish_id")
        if box and dish_id:
            cached_crop(record, dish_id, box, False)
