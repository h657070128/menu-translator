import json
import os
import subprocess
import tempfile
from pathlib import Path
import logging

from django.conf import settings
from django.http import HttpResponse, JsonResponse, StreamingHttpResponse
from PIL import Image
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, MultiPartParser

from .access import COOKIE, code_matches, request_code, request_invited
from .crops import cached_crop, ensure_crops, thumbnail_jpeg
from .fx import latest as latest_fx
from .models import Recognition
from .pricing import price_result
from .titles import display_title, restaurant_name

logger = logging.getLogger(__name__)

PRESETS = {
    "fast": {"flash": "qwen_flash_off", "sol": "sol_high", "luna": "luna_low", "qwen_max": "qwen_max_low"},
    "detailed": {"flash": "qwen_flash_off", "sol": "sol_high", "luna": "luna_low", "qwen_max": "qwen_max_low"},
}
DEFAULT_MODEL = {"fast": "flash", "detailed": "flash"}
PAGE_SIZE = 10


def _provider_configured(recognizer, key_name):
    if os.environ.get(key_name):
        return True
    env_file = Path(recognizer) / ".env"
    if not env_file.exists():
        return False
    for line in env_file.read_text().splitlines():
        if line.startswith(key_name + "=") and line.split("=", 1)[1].strip():
            return True
    return False


def title_from(result):
    return restaurant_name(result) or "未命名菜单"


def rates_for(record):
    rates = record.fx if (record.fx or {}).get("perCny", {}).get("UZS") else None
    if rates:
        return rates
    rates = latest_fx()
    if rates:
        record.fx = rates
        record.save(update_fields=["fx"])
        logger.info("history fx filled record=%s", record.id)
    else:
        logger.warning("history fx unavailable record=%s", record.id)
    return rates


def cached_image(response):
    response["Cache-Control"] = "private, max-age=3600"
    return response


def record_payload(record):
    rates = rates_for(record)
    result = record.result or {}
    return {
        "id": record.id,
        "created_at": record.created_at.isoformat(),
        "mode": record.mode,
        "model_name": record.model_name,
        "status": record.status,
        "call_id": record.call_id,
        "title": display_title(record),
        "item_count": record.item_count,
        "fx": rates,
        "result": price_result(result, rates),
        "basket": record.basket if isinstance(record.basket, list) else [],
    }


def invited(view):
    def wrapped(request, *args, **kwargs):
        if not request_invited(request):
            logger.warning("invite rejected path=%s", request.path)
            return JsonResponse({"error": "INVITE_REQUIRED"}, status=401)
        return view(request, *args, **kwargs)
    wrapped.__name__ = view.__name__
    return wrapped


@api_view(["GET"])
def session(request):
    code = request_code(request)
    if code_matches(code):
        logger.info("session accepted")
        return JsonResponse({"ok": True, "code": code, "features": {"tour": settings.FEATURE_TOUR_UZ}})
    logger.info("session missing invite")
    return JsonResponse({"ok": False})


@api_view(["POST"])
def invite(request):
    code = str(request.data.get("code") or "").strip()
    if not code_matches(code):
        logger.warning("invite invalid")
        return JsonResponse({"error": "INVALID_INVITE"}, status=403)
    logger.info("invite accepted")
    response = JsonResponse({"ok": True, "features": {"tour": settings.FEATURE_TOUR_UZ}})
    response.set_cookie(COOKIE, code, httponly=True, samesite="Lax", max_age=60 * 60 * 24 * 30)
    return response


@api_view(["GET"])
@invited
def history_list(request):
    try:
        page = int(request.query_params.get("page", "1"))
    except ValueError:
        page = 1
    if page < 1:
        page = 1
    total = Recognition.objects.count()
    start = (page - 1) * PAGE_SIZE
    rows = Recognition.objects.all()[start:start + PAGE_SIZE]
    logger.info("history list page=%s total=%s", page, total)
    return JsonResponse({
        "records": [
            {
                "id": row.id,
                "created_at": row.created_at.isoformat(),
                "mode": row.mode,
                "model_name": row.model_name,
                "status": row.status,
                "call_id": row.call_id,
                "title": display_title(row),
                "item_count": row.item_count,
            }
            for row in rows
        ],
        "page": page,
        "pageSize": PAGE_SIZE,
        "total": total,
    })


@api_view(["GET", "DELETE"])
@invited
def history_detail(request, record_id):
    record = Recognition.objects.filter(pk=record_id).first()
    if record is None:
        logger.warning("history missing record=%s", record_id)
        return JsonResponse({"error": "NOT_FOUND"}, status=404)
    if request.method == "DELETE":
        record.delete()
        logger.info("history deleted record=%s", record_id)
        return JsonResponse({"deleted": True})
    logger.info("history open record=%s title=%s mode=%s basket=%s", record_id, display_title(record), record.mode, len(record.basket or []))
    return JsonResponse(record_payload(record))


def clean_basket(raw):
    if not isinstance(raw, list):
        return None
    lines = []
    for item in raw[:200]:
        if not isinstance(item, dict):
            continue
        dish_id = str(item.get("dishId") or "").strip()
        key = str(item.get("key") or "").strip()
        try:
            qty = int(item.get("qty"))
        except (TypeError, ValueError):
            continue
        if not dish_id or not key or qty < 1 or qty > 99:
            continue
        line = {
            "key": key[:200],
            "dishId": dish_id[:128],
            "combinationId": item.get("combinationId"),
            "qty": qty,
        }
        variant = item.get("variant")
        if isinstance(variant, dict):
            line["variant"] = {
                "id": str(variant.get("id") or "")[:64],
                "label": str(variant.get("label") or "")[:255],
                "originalLabel": str(variant.get("originalLabel") or "")[:255],
                "amount": variant.get("amount"),
                "cny": variant.get("cny"),
                "text": str(variant.get("text") or "")[:255],
            }
        lines.append(line)
    return lines


@api_view(["PUT"])
@invited
def history_basket(request, record_id):
    record = Recognition.objects.filter(pk=record_id).first()
    if record is None:
        logger.warning("basket missing record=%s", record_id)
        return JsonResponse({"error": "NOT_FOUND"}, status=404)
    lines = clean_basket(request.data.get("lines"))
    if lines is None:
        logger.warning("basket invalid record=%s", record_id)
        return JsonResponse({"error": "INVALID_BASKET"}, status=400)
    record.basket = lines
    record.save(update_fields=["basket"])
    logger.info("basket saved record=%s lines=%s", record_id, len(lines))
    return JsonResponse({"basket": lines})


@api_view(["GET"])
@invited
def history_image(request, record_id):
    record = Recognition.objects.filter(pk=record_id).only("image", "image_type").first()
    if record is None or not record.image:
        logger.warning("history image missing record=%s", record_id)
        return HttpResponse(status=404)
    logger.info("history image record=%s", record_id)
    return cached_image(HttpResponse(bytes(record.image), content_type=record.image_type or "image/jpeg"))


@api_view(["GET"])
@invited
def history_thumb(request, record_id):
    record = Recognition.objects.filter(pk=record_id).only("id", "image").first()
    if record is None or not record.image:
        logger.warning("history thumb missing record=%s", record_id)
        return HttpResponse(status=404)
    logger.info("history thumb record=%s", record_id)
    return cached_image(HttpResponse(thumbnail_jpeg(record), content_type="image/jpeg"))


@api_view(["GET"])
@invited
def history_crop(request, record_id, dish_id):
    record = Recognition.objects.filter(pk=record_id).first()
    if record is None or not record.image:
        logger.warning("history crop missing record=%s", record_id)
        return HttpResponse(status=404)
    if record.mode != "detailed":
        logger.info("history crop skipped record=%s mode=%s", record_id, record.mode)
        return HttpResponse(status=404)
    result = ensure_crops(record)
    dish = next((item for item in result.get("items") or [] if item.get("dish_id") == dish_id), None)
    box = (dish or {}).get("crop")
    if not box:
        logger.warning("history crop box missing record=%s dish=%s", record_id, dish_id)
        return HttpResponse(status=404)
    full = request.query_params.get("full") == "1"
    logger.info("history crop record=%s dish=%s full=%s", record_id, dish_id, full)
    return cached_image(HttpResponse(cached_crop(record, dish_id, box, full), content_type="image/jpeg"))


def _shrink_image(upload, source):
    from PIL import ImageOps
    Image.MAX_IMAGE_PIXELS = 120_000_000
    img = ImageOps.exif_transpose(Image.open(upload))
    if img.mode != "RGB":
        img = img.convert("RGB")
    img.thumbnail((4096, 4096))
    for quality in (88, 80, 70, 60):
        img.save(source, "JPEG", quality=quality)
        if source.stat().st_size <= 6 * 1024 * 1024:
            return
        img.thumbnail((int(img.width * 0.8), int(img.height * 0.8)))


@api_view(["POST"])
@invited
@parser_classes([MultiPartParser, FormParser])
def recognize(request):
    mode = request.query_params.get("mode")
    logger.info("recognize start mode=%s model=%s", request.query_params.get("mode"), request.query_params.get("model"))
    if mode not in PRESETS:
        logger.warning("recognize invalid mode=%s", mode)
        return JsonResponse({"error": "INVALID_MODE"}, status=400)
    model = request.query_params.get("model") or DEFAULT_MODEL[mode]
    if model not in PRESETS[mode]:
        logger.warning("recognize invalid model=%s mode=%s", model, mode)
        return JsonResponse({"error": "INVALID_MODEL_FOR_MODE"}, status=400)
    upload = request.FILES.get("image")
    if upload is None or upload.size == 0:
        logger.warning("recognize missing upload")
        return JsonResponse({"error": "INVALID_UPLOAD"}, status=400)
    if upload.size > 40 * 1024 * 1024:
        logger.warning("recognize image too large bytes=%s", upload.size)
        return JsonResponse({"error": "IMAGE_TOO_LARGE"}, status=413)

    recognizer = Path(os.environ["RECOGNIZER_DIR"])
    node = os.environ.get("NODE_BIN", "node")
    key_name = "OPENAI_API_KEY" if PRESETS[mode][model] in ("sol_high", "luna_low") else "QWEN_API_KEY"
    if not _provider_configured(recognizer, key_name):
        logger.warning("recognize provider missing model=%s", model)
        return JsonResponse({"error": "PROVIDER_NOT_CONFIGURED"}, status=503)
    try:
        Image.open(upload).verify()
    except Exception:
        logger.warning("recognize invalid image")
        return JsonResponse({"error": "INVALID_IMAGE"}, status=400)
    finally:
        upload.seek(0)
    suffix = Path(upload.name or "menu.jpg").suffix or ".jpg"
    work = tempfile.TemporaryDirectory()
    source = Path(work.name) / f"upload{suffix}"
    result_path = Path(work.name) / "result.json"
    image_path = Path(work.name) / "menu.jpg"
    fx_path = Path(work.name) / "fx.json"
    rates = latest_fx()
    if rates:
        fx_path.write_text(json.dumps(rates))
    if upload.size > 6 * 1024 * 1024:
        try:
            _shrink_image(upload, source)
        except Exception:
            logger.warning("recognize shrink failed")
            return JsonResponse({"error": "INVALID_IMAGE"}, status=400)
    else:
        with source.open("wb") as handle:
            for chunk in upload.chunks():
                handle.write(chunk)

    def stream():
        try:
            command = [
                node, "--env-file=.env", "recognize-cli.js",
                "--mode", mode, "--model", model, "--image", str(source),
                "--result", str(result_path), "--image-out", str(image_path),
            ]
            if rates:
                command.extend(["--fx", str(fx_path)])
            process = subprocess.Popen(
                command,
                cwd=recognizer,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            assert process.stdout is not None
            while True:
                chunk = os.read(process.stdout.fileno(), 1024)
                if not chunk:
                    break
                yield chunk
            code = process.wait(timeout=180)
            if code != 0:
                err = process.stderr.read().decode("utf-8", "replace")[-2000:] if process.stderr else ""
                logger.error("recognizer exited %s: %s", code, err.strip())
            if code == 0 and result_path.exists():
                payload = json.loads(result_path.read_text())
                result = payload.get("result") or {"items": []}
                image = image_path.read_bytes() if image_path.exists() else None
                record = Recognition.objects.create(
                    mode=mode,
                    model_name=model,
                    preset=PRESETS[mode][model],
                    status=payload.get("status") or "failed",
                    call_id=payload.get("call_id") or "",
                    title=title_from(result),
                    item_count=len(result.get("items") or []),
                    fx=payload.get("fx") or rates,
                    result=result,
                    image=image,
                )
                logger.info("recognize saved record=%s title=%s items=%s status=%s", record.id, record.title, record.item_count, record.status)
                if mode == "detailed":
                    ensure_crops(record)
                    logger.info("recognize crops ready record=%s", record.id)
                else:
                    logger.info("recognize crops skipped record=%s mode=%s", record.id, mode)
        finally:
            work.cleanup()

    response = StreamingHttpResponse(stream(), content_type="text/event-stream; charset=utf-8")
    response["Cache-Control"] = "no-cache, no-transform"
    response["X-Accel-Buffering"] = "no"
    return response
