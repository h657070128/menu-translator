import base64
import io
import json
import logging
import os
import urllib.request
from pathlib import Path

from PIL import Image

from .http import urlopen

logger = logging.getLogger(__name__)
ENDPOINT = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
MODEL = "qwen3.8-flash"


def _env_key(*names):
    for name in names:
        key = os.environ.get(name)
        if key:
            return key
    env_file = Path(os.environ.get("RECOGNIZER_DIR", "")) / ".env"
    if not env_file.exists():
        return ""
    prefixes = tuple(name + "=" for name in names)
    for line in env_file.read_text().splitlines():
        if line.startswith(prefixes):
            value = line.split("=", 1)[1].strip()
            if value:
                return value
    return ""


def qwen_key():
    return _env_key("QWEN_API_KEY", "DASHSCOPE_API_KEY")


def openai_key():
    env_file = Path(os.environ.get("RECOGNIZER_DIR", "")) / ".env"
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            if line.startswith("OPENAI_API_KEY="):
                value = line.split("=", 1)[1].strip()
                if value:
                    return value
    return os.environ.get("OPENAI_API_KEY") or ""


def locate_image(image_bytes):
    image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    image.thumbnail((1280, 1280))
    output = io.BytesIO()
    image.save(output, format="JPEG", quality=80)
    return output.getvalue()


def locate_dishes(image_bytes, dishes):
    names = [dish.get("original_name") or dish.get("chinese_name") or "" for dish in dishes]
    names = [name for name in names if name]
    key = qwen_key()
    if not names or not key or not image_bytes:
        logger.warning("locate skipped names=%s key=%s image=%s", len(names), bool(key), bool(image_bytes))
        return {}
    logger.info("locate start dishes=%s", len(names))
    image_bytes = locate_image(image_bytes)
    prompt = (
        "Locate each dish on this menu photo. Return JSON only, no markdown.\n"
        'Schema: {"boxes":[{"name":"exact dish name","x":0.0,"y":0.0,"w":0.0,"h":0.0}]}\n'
        "x, y, w, h are fractions of image width and height. Origin is the top-left corner.\n"
        "Each box must cover that dish as printed: its photo if the menu shows one, plus the name and price.\n"
        "Use these dish names exactly:\n"
        + json.dumps(names, ensure_ascii=False)
    )
    body = {
        "model": MODEL,
        "response_format": {"type": "json_object"},
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": prompt},
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(image_bytes).decode("ascii")}},
            ],
        }],
    }
    request = urllib.request.Request(
        ENDPOINT,
        data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=60, direct=True) as response:
        payload = json.load(response)
    text = payload["choices"][0]["message"]["content"]
    data = json.loads(text)
    found = {}
    for box in data.get("boxes") or []:
        name = str(box.get("name") or "").strip()
        parsed = normalize_box(box)
        if name and parsed:
            found[name.casefold()] = parsed
    boxes = {}
    for dish in dishes:
        key_name = (dish.get("original_name") or dish.get("chinese_name") or "").strip().casefold()
        if key_name in found:
            boxes[dish["dish_id"]] = found[key_name]
    logger.info("locate done boxes=%s", len(boxes))
    return boxes


def normalize_box(box):
    try:
        x = float(box.get("x"))
        y = float(box.get("y"))
        w = float(box.get("w"))
        h = float(box.get("h"))
    except (TypeError, ValueError):
        return None
    scale = 1000 if max(x, y, w, h) > 1.5 else 1
    x, y, w, h = x / scale, y / scale, w / scale, h / scale
    if w <= 0 or h <= 0:
        return None
    x = min(max(x, 0), 1)
    y = min(max(y, 0), 1)
    w = min(w, 1 - x)
    h = min(h, 1 - y)
    if w < 0.02 or h < 0.02:
        return None
    pad_x, pad_y = w * 0.04, h * 0.04
    x = max(0, x - pad_x)
    y = max(0, y - pad_y)
    w = min(1 - x, w + pad_x * 2)
    h = min(1 - y, h + pad_y * 2)
    return {"x": round(x, 4), "y": round(y, 4), "w": round(w, 4), "h": round(h, 4)}
