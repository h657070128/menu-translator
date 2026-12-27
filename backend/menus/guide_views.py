import io
import logging

from django.conf import settings
from django.http import HttpResponse, JsonResponse
from PIL import Image
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser

from .guide import jpeg_bytes, speak, tour_followup, tour_story, translate_audio, translate_image, translate_text
from .place import reverse_place_label
from .models import TourStory, TranslateTurn
from .qwen import AUDIO_MODELS, FLASH, OMNI, TTS_MODEL, VISION_MODELS, resolve_model
from .views import invited

logger = logging.getLogger(__name__)
PAGE_SIZE = 10
AUDIO_TYPES = {
    "audio/wav": "wav",
    "audio/wave": "wav",
    "audio/x-wav": "wav",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mp4": "mp4",
}


def tour_enabled():
    return bool(getattr(settings, "FEATURE_TOUR_UZ", True))


def page_args(request):
    try:
        page = int(request.query_params.get("page", "1"))
    except ValueError:
        page = 1
    return max(page, 1)


def thumb_jpeg(raw):
    image = Image.open(io.BytesIO(bytes(raw))).convert("RGB")
    image.thumbnail((96, 96))
    output = io.BytesIO()
    image.save(output, format="JPEG", quality=70)
    return output.getvalue()


def read_image(request):
    upload = request.FILES.get("image")
    if upload is None or upload.size == 0:
        return None, JsonResponse({"error": "INVALID_UPLOAD"}, status=400)
    if upload.size > 40 * 1024 * 1024:
        return None, JsonResponse({"error": "IMAGE_TOO_LARGE"}, status=413)
    raw = upload.read()
    try:
        Image.open(io.BytesIO(raw)).verify()
        return jpeg_bytes(raw), None
    except Exception:
        return None, JsonResponse({"error": "INVALID_IMAGE"}, status=400)


def chosen_model(raw, allowed, default):
    try:
        return resolve_model(raw, allowed, default), None
    except ValueError:
        return None, JsonResponse({"error": "INVALID_MODEL"}, status=400)


def tour_payload(record):
    followups = record.followups if isinstance(record.followups, list) else []
    return {
        "id": record.id,
        "created_at": record.created_at.isoformat(),
        "title": record.title,
        "note": record.note,
        "story": record.story,
        "vision_model": record.vision_model or FLASH,
        "followups": followups,
    }


def turn_payload(record):
    return {
        "id": record.id,
        "created_at": record.created_at.isoformat(),
        "kind": record.kind,
        "source_lang": record.source_lang,
        "target_lang": record.target_lang,
        "original": record.original,
        "translation": record.translation,
        "model_name": record.model_name or (OMNI if record.kind == "audio" else FLASH),
        "tts_model": TTS_MODEL,
        "has_image": bool(record.image),
    }


def provider_error(exc):
    message = str(exc)
    if "PROVIDER_NOT_CONFIGURED" in message:
        return JsonResponse({"error": "PROVIDER_NOT_CONFIGURED"}, status=503)
    logger.exception("guide provider failed")
    return JsonResponse({"error": "PROVIDER_FAILED"}, status=502)


@api_view(["GET"])
@invited
def tour_place(request):
    if not tour_enabled():
        return JsonResponse({"error": "FEATURE_DISABLED"}, status=404)
    try:
        lat = float(request.query_params.get("lat"))
        lng = float(request.query_params.get("lng"))
    except (TypeError, ValueError):
        return JsonResponse({"error": "INVALID_LOCATION"}, status=400)
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        return JsonResponse({"error": "INVALID_LOCATION"}, status=400)
    place = None
    try:
        place = reverse_place_label(lat, lng)
    except Exception:
        logger.exception("tour place lookup failed")
    if not place:
        place = f"{lat:.5f}, {lng:.5f}"
    return JsonResponse({"place": place, "lat": lat, "lng": lng})


@api_view(["POST"])
@invited
@parser_classes([MultiPartParser, FormParser])
def tour_create(request):
    if not tour_enabled():
        return JsonResponse({"error": "FEATURE_DISABLED"}, status=404)
    image, error = read_image(request)
    if error:
        return error
    note = str(request.data.get("note") or "").strip()[:500]
    model, error = chosen_model(request.data.get("model"), VISION_MODELS, "flash")
    if error:
        return error
    try:
        result = tour_story(image, note, model)
    except Exception as exc:
        return provider_error(exc)
    record = TourStory.objects.create(
        note=note,
        title=result["title"],
        story=result["story"],
        vision_model=model,
        followups=[],
        image=image,
        image_type="image/jpeg",
    )
    logger.info("tour saved id=%s title=%s", record.id, record.title)
    return JsonResponse(tour_payload(record))


@api_view(["GET"])
@invited
def tour_list(request):
    if not tour_enabled():
        return JsonResponse({"error": "FEATURE_DISABLED"}, status=404)
    page = page_args(request)
    total = TourStory.objects.count()
    start = (page - 1) * PAGE_SIZE
    rows = TourStory.objects.all()[start:start + PAGE_SIZE]
    return JsonResponse({
        "records": [
            {
                "id": row.id,
                "created_at": row.created_at.isoformat(),
                "title": row.title,
                "note": row.note,
                "vision_model": row.vision_model or FLASH,
            }
            for row in rows
        ],
        "page": page,
        "pageSize": PAGE_SIZE,
        "total": total,
    })


@api_view(["GET", "DELETE"])
@invited
def tour_detail(request, record_id):
    if not tour_enabled():
        return JsonResponse({"error": "FEATURE_DISABLED"}, status=404)
    record = TourStory.objects.filter(pk=record_id).first()
    if record is None:
        return JsonResponse({"error": "NOT_FOUND"}, status=404)
    if request.method == "DELETE":
        record.delete()
        logger.info("tour deleted id=%s", record_id)
        return JsonResponse({"deleted": True})
    return JsonResponse(tour_payload(record))


@api_view(["POST"])
@invited
@parser_classes([JSONParser])
def tour_ask(request, record_id):
    if not tour_enabled():
        return JsonResponse({"error": "FEATURE_DISABLED"}, status=404)
    record = TourStory.objects.filter(pk=record_id).first()
    if record is None:
        return JsonResponse({"error": "NOT_FOUND"}, status=404)
    question = str(request.data.get("question") or "").strip()[:500]
    if not question:
        return JsonResponse({"error": "EMPTY_TEXT"}, status=400)
    model, error = chosen_model(request.data.get("model"), VISION_MODELS, "flash")
    if error:
        return error
    followups = record.followups if isinstance(record.followups, list) else []
    try:
        answer = tour_followup(bytes(record.image or b""), record.story, record.note, followups, question, model)
    except Exception as exc:
        return provider_error(exc)
    followups = followups + [{"question": question, "answer": answer, "model": model}]
    record.followups = followups
    record.save(update_fields=["followups"])
    logger.info("tour followup saved id=%s model=%s", record.id, model)
    return JsonResponse(tour_payload(record))


@api_view(["GET"])
@invited
def tour_image(request, record_id):
    if not tour_enabled():
        return JsonResponse({"error": "FEATURE_DISABLED"}, status=404)
    record = TourStory.objects.filter(pk=record_id).only("image", "image_type").first()
    if record is None or not record.image:
        return HttpResponse(status=404)
    return HttpResponse(bytes(record.image), content_type=record.image_type or "image/jpeg")


@api_view(["GET"])
@invited
def tour_thumb(request, record_id):
    if not tour_enabled():
        return JsonResponse({"error": "FEATURE_DISABLED"}, status=404)
    record = TourStory.objects.filter(pk=record_id).only("image").first()
    if record is None or not record.image:
        return HttpResponse(status=404)
    return HttpResponse(thumb_jpeg(record.image), content_type="image/jpeg")


def save_turn(kind, result, image=None, model_name=""):
    record = TranslateTurn.objects.create(
        kind=kind,
        source_lang=result["source_lang"],
        target_lang=result["target_lang"],
        original=result["original"],
        translation=result["translation"],
        model_name=model_name,
        image=image,
        image_type="image/jpeg",
    )
    logger.info("translate saved id=%s kind=%s source=%s", record.id, kind, result["source_lang"])
    return JsonResponse(turn_payload(record))


@api_view(["POST"])
@invited
@parser_classes([JSONParser])
def translate_text_view(request):
    text = str(request.data.get("text") or "").strip()
    source = str(request.data.get("source_lang") or "uz").strip()
    if not text:
        return JsonResponse({"error": "EMPTY_TEXT"}, status=400)
    model, error = chosen_model(request.data.get("model"), VISION_MODELS, "flash")
    if error:
        return error
    try:
        result = translate_text(text[:2000], source, model=model)
    except Exception as exc:
        return provider_error(exc)
    return save_turn("text", result, model_name=model)


@api_view(["POST"])
@invited
@parser_classes([MultiPartParser, FormParser])
def translate_audio_view(request):
    upload = request.FILES.get("audio")
    source = str(request.data.get("source_lang") or "uz").strip()
    if upload is None or upload.size == 0:
        return JsonResponse({"error": "INVALID_UPLOAD"}, status=400)
    if upload.size > 8 * 1024 * 1024:
        return JsonResponse({"error": "AUDIO_TOO_LARGE"}, status=413)
    audio_format = AUDIO_TYPES.get(upload.content_type or "", "")
    name = (upload.name or "").lower()
    if not audio_format:
        for suffix, fmt in ((".wav", "wav"), (".mp3", "mp3"), (".webm", "webm"), (".ogg", "ogg"), (".m4a", "mp4")):
            if name.endswith(suffix):
                audio_format = fmt
                break
    if not audio_format:
        audio_format = "wav"
    model, error = chosen_model(request.data.get("model"), AUDIO_MODELS, "omni")
    if error:
        return error
    try:
        result = translate_audio(upload.read(), audio_format, source, model)
    except Exception as exc:
        return provider_error(exc)
    if not result["original"] and not result["translation"]:
        return JsonResponse({"error": "EMPTY_TRANSLATION"}, status=422)
    return save_turn("audio", result, model_name=model)


@api_view(["POST"])
@invited
@parser_classes([MultiPartParser, FormParser])
def translate_image_view(request):
    image, error = read_image(request)
    if error:
        return error
    model, error = chosen_model(request.data.get("model"), VISION_MODELS, "flash")
    if error:
        return error
    try:
        result = translate_image(image, model=model)
    except Exception as exc:
        return provider_error(exc)
    return save_turn("image", result, image=image, model_name=model)


@api_view(["GET"])
@invited
def translate_list(request):
    page = page_args(request)
    total = TranslateTurn.objects.count()
    start = (page - 1) * PAGE_SIZE
    rows = TranslateTurn.objects.all()[start:start + PAGE_SIZE]
    return JsonResponse({
        "records": [turn_payload(row) for row in rows],
        "page": page,
        "pageSize": PAGE_SIZE,
        "total": total,
    })


@api_view(["GET", "DELETE"])
@invited
def translate_detail(request, record_id):
    record = TranslateTurn.objects.filter(pk=record_id).first()
    if record is None:
        return JsonResponse({"error": "NOT_FOUND"}, status=404)
    if request.method == "DELETE":
        record.delete()
        logger.info("translate deleted id=%s", record_id)
        return JsonResponse({"deleted": True})
    return JsonResponse(turn_payload(record))


@api_view(["GET"])
@invited
def translate_image_file(request, record_id):
    record = TranslateTurn.objects.filter(pk=record_id).only("image", "image_type").first()
    if record is None or not record.image:
        return HttpResponse(status=404)
    return HttpResponse(bytes(record.image), content_type=record.image_type or "image/jpeg")


@api_view(["GET"])
@invited
def translate_thumb(request, record_id):
    record = TranslateTurn.objects.filter(pk=record_id).only("image").first()
    if record is None or not record.image:
        return HttpResponse(status=404)
    return HttpResponse(thumb_jpeg(record.image), content_type="image/jpeg")


@api_view(["POST"])
@invited
@parser_classes([JSONParser])
def tts_view(request):
    text = str(request.data.get("text") or "").strip()
    lang = str(request.data.get("lang") or "zh").strip()
    if not text:
        return JsonResponse({"error": "EMPTY_TEXT"}, status=400)
    try:
        audio, content_type = speak(text[:4000], lang if lang in {"zh", "en", "uz"} else "zh")
    except Exception as exc:
        return provider_error(exc)
    return HttpResponse(audio, content_type=content_type or "audio/mpeg")
