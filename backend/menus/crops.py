import io

from PIL import Image

from .locate import locate_dishes


def ensure_crops(record):
    result = record.result or {}
    items = result.get("items") or []
    if not items or not record.image:
        return result
    if all(isinstance(item.get("crop"), dict) for item in items):
        return result
    try:
        boxes = locate_dishes(bytes(record.image), items)
    except Exception:
        return result
    if not boxes:
        return result
    updated = []
    for item in items:
        box = boxes.get(item.get("dish_id"))
        updated.append({**item, "crop": box} if box else item)
    record.result = {**result, "items": updated}
    record.save(update_fields=["result"])
    return record.result


def crop_jpeg(image_bytes, box, max_side=None):
    image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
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
