import io
import json
import os
import subprocess
import tempfile
from pathlib import Path
import logging

from django.http import HttpResponse, JsonResponse, StreamingHttpResponse
from PIL import Image
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, MultiPartParser

from .access import COOKIE, code_matches, request_code, request_invited
from .crops import crop_jpeg, ensure_crops
from .fx import latest as latest_fx
from .models import Recognition
from .pricing import price_result

logger = logging.getLogger(__name__)

PRESETS = {
    "fast": {"flash": "qwen_flash_off"},
    "detailed": {"astra": "astra_high", "qwen_max": "qwen_max_low"},
}
DEFAULT_MODEL = {"fast": "flash", "detailed": "astra"}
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
    title = (result or {}).get("menu_title")
    if isinstance(title, str) and title.strip():
        return title.strip()[:255]
    if isinstance(title, dict):
        for key in ("chinese", "zh", "original", "text"):
            value = title.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()[:255]
    items = (result or {}).get("items") or []
    if items:
        dish = items[0]
        return (dish.get("chinese_name") or dish.get("original_name") or "未命名菜单")[:255]
    return "未命名菜单"


def rates_for(record):
    rates = record.fx if (record.fx or {}).get("perCny", {}).get("UZS") else None
    if rates:
        return rates
    rates = latest_fx()
    if rates:
        record.fx = rates
        record.save(update_fields=["fx"])
    return rates


def record_payload(record):
    rates = rates_for(record)
    result = ensure_crops(record)
    return {
        "id": record.id,
        "created_at": record.created_at.isoformat(),
        "mode": record.mode,
        "model_name": record.model_name,
        "status": record.status,
        "call_id": record.call_id,
        "title": record.title,
        "item_count": record.item_count,
        "fx": rates,
        "result": price_result(result, rates),
    }


def invited(view):
    def wrapped(request, *args, **kwargs):
        if not request_invited(request):
            return JsonResponse({"error": "INVITE_REQUIRED"}, status=401)
        return view(request, *args, **kwargs)
    wrapped.__name__ = view.__name__
    return wrapped


@api_view(["GET"])
def session(request):
    code = request_code(request)
    if code_matches(code):
        return JsonResponse({"ok": True, "code": code})
    return JsonResponse({"ok": False})


@api_view(["POST"])
def invite(request):
    code = str(request.data.get("code") or "").strip()
    if not code_matches(code):
        return JsonResponse({"error": "INVALID_INVITE"}, status=403)
    response = JsonResponse({"ok": True})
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
    return JsonResponse({
        "records": [
            {
                "id": row.id,
                "created_at": row.created_at.isoformat(),
                "mode": row.mode,
                "model_name": row.model_name,
                "status": row.status,
                "call_id": row.call_id,
                "title": row.title,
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
        return JsonResponse({"error": "NOT_FOUND"}, status=404)
    if request.method == "DELETE":
        record.delete()
        return JsonResponse({"deleted": True})
    return JsonResponse(record_payload(record))


@api_view(["GET"])
@invited
def history_image(request, record_id):
    record = Recognition.objects.filter(pk=record_id).only("image", "image_type").first()
    if record is None or not record.image:
        return HttpResponse(status=404)
    return HttpResponse(bytes(record.image), content_type=record.image_type or "image/jpeg")


@api_view(["GET"])
@invited
def history_thumb(request, record_id):
    record = Recognition.objects.filter(pk=record_id).only("image").first()
    if record is None or not record.image:
        return HttpResponse(status=404)
    image = Image.open(io.BytesIO(bytes(record.image)))
    image = image.convert("RGB")
    image.thumbnail((96, 96))
    output = io.BytesIO()
    image.save(output, format="JPEG", quality=70)
    return HttpResponse(output.getvalue(), content_type="image/jpeg")


@api_view(["GET"])
@invited
def history_crop(request, record_id, dish_id):
    record = Recognition.objects.filter(pk=record_id).first()
    if record is None or not record.image:
        return HttpResponse(status=404)
    result = ensure_crops(record)
    dish = next((item for item in result.get("items") or [] if item.get("dish_id") == dish_id), None)
    box = (dish or {}).get("crop")
    if not box:
        return HttpResponse(status=404)
    full = request.query_params.get("full") == "1"
    image = crop_jpeg(bytes(record.image), box, None if full else 240)
    return HttpResponse(image, content_type="image/jpeg")


@api_view(["POST"])
@invited
@parser_classes([MultiPartParser, FormParser])
def recognize(request):
    mode = request.query_params.get("mode")
    if mode not in PRESETS:
        return JsonResponse({"error": "INVALID_MODE"}, status=400)
    model = request.query_params.get("model") or DEFAULT_MODEL[mode]
    if model not in PRESETS[mode]:
        return JsonResponse({"error": "INVALID_MODEL_FOR_MODE"}, status=400)
    upload = request.FILES.get("image")
    if upload is None or upload.size == 0:
        return JsonResponse({"error": "INVALID_UPLOAD"}, status=400)
    if upload.size > 8 * 1024 * 1024:
        return JsonResponse({"error": "IMAGE_TOO_LARGE"}, status=413)

    recognizer = Path(os.environ["RECOGNIZER_DIR"])
    node = os.environ.get("NODE_BIN", "node")
    key_name = "OPENAI_API_KEY" if PRESETS[mode][model] == "astra_high" else "QWEN_API_KEY"
    if not _provider_configured(recognizer, key_name):
        return JsonResponse({"error": "PROVIDER_NOT_CONFIGURED"}, status=503)
    try:
        Image.open(upload).verify()
    except Exception:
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
                ensure_crops(record)
        finally:
            work.cleanup()

    response = StreamingHttpResponse(stream(), content_type="text/event-stream; charset=utf-8")
    response["Cache-Control"] = "no-cache, no-transform"
    response["X-Accel-Buffering"] = "no"
    return response
