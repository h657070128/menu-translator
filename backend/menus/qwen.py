import json
import logging
import urllib.request

from .http import openai_urlopen, urlopen
from .locate import openai_key, qwen_key

logger = logging.getLogger(__name__)
CHAT = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
OPENAI = "https://api.openai.com/v1/responses"
TTS = "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation"
FLASH = "qwen3.8-flash"
MAX = "qwen4-max"
OMNI = "qwen3.8-omni-flash"
SOL = "gpt-6.2-sol"
LUNA = "gpt-6-luna"
TTS_MODEL = "qwen3-tts-flash"
OPENAI_MODELS = {
    SOL: {"reasoning": {"effort": "low"}},
    LUNA: {"reasoning": {"effort": "medium"}},
}
VISION_MODELS = {
    "flash": FLASH,
    "max": MAX,
    "omni": OMNI,
    "sol": SOL,
    "luna": LUNA,
}
AUDIO_MODELS = {
    "omni": OMNI,
    "sol": SOL,
    "luna": LUNA,
}


def resolve_model(choice, allowed, default):
    key = str(choice or default).strip()
    if key in allowed:
        return allowed[key]
    if key in allowed.values():
        return key
    raise ValueError("INVALID_MODEL")


def _openai_content(content):
    if isinstance(content, str):
        return [{"type": "input_text", "text": content}]
    parts = []
    for part in content or []:
        if not isinstance(part, dict):
            continue
        kind = part.get("type")
        if kind == "text":
            parts.append({"type": "input_text", "text": str(part.get("text") or "")})
        elif kind == "image_url":
            url = ((part.get("image_url") or {}).get("url") or "")
            if url:
                parts.append({"type": "input_image", "image_url": url, "detail": "original"})
        elif kind == "input_audio":
            audio = part.get("input_audio") or {}
            data = str(audio.get("data") or "")
            if "," in data and data.startswith("data:"):
                data = data.split(",", 1)[1]
            parts.append({
                "type": "input_audio",
                "input_audio": {"data": data, "format": audio.get("format") or "wav"},
            })
    return parts


def _openai_text(payload):
    if isinstance(payload.get("output_text"), str) and payload["output_text"].strip():
        return payload["output_text"].strip()
    chunks = []
    for item in payload.get("output") or []:
        if not isinstance(item, dict) or item.get("type") != "message":
            continue
        for part in item.get("content") or []:
            if isinstance(part, dict) and part.get("type") in {"output_text", "text"}:
                chunks.append(str(part.get("text") or ""))
    return "".join(chunks).strip()


def openai_chat(model, messages, timeout=90):
    key = openai_key()
    if not key:
        raise RuntimeError("PROVIDER_NOT_CONFIGURED")
    body = {
        "model": model,
        "store": False,
        "text": {"format": {"type": "json_object"}},
        "input": [
            {"role": item.get("role") or "user", "content": _openai_content(item.get("content"))}
            for item in messages
        ],
    }
    body.update(OPENAI_MODELS[model])
    request = urllib.request.Request(
        OPENAI,
        data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        method="POST",
    )
    with openai_urlopen(request, timeout=timeout) as response:
        payload = json.load(response)
    text = _openai_text(payload)
    if not text:
        raise RuntimeError("PROVIDER_FAILED")
    return text


def chat(model, messages, timeout=90, extra=None):
    if model in OPENAI_MODELS:
        return openai_chat(model, messages, timeout)
    key = qwen_key()
    if not key:
        raise RuntimeError("PROVIDER_NOT_CONFIGURED")
    body = {"model": model, "messages": messages}
    if extra:
        body.update(extra)
    request = urllib.request.Request(
        CHAT,
        data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=timeout, direct=True) as response:
        payload = json.load(response)
    content = payload["choices"][0]["message"]["content"]
    if isinstance(content, list):
        content = "".join(part.get("text") or "" for part in content if isinstance(part, dict))
    return str(content or "").strip()


def parse_json(text):
    raw = str(text or "").strip()
    if raw.startswith("```"):
        raw = raw.strip("`")
        raw = raw.split("\n", 1)[-1]
    start = raw.find("{")
    end = raw.rfind("}")
    if start < 0 or end < start:
        raise ValueError("INVALID_MODEL_JSON")
    return json.loads(raw[start:end + 1])


def tts_chunk(text, language_type):
    key = qwen_key()
    if not key:
        raise RuntimeError("PROVIDER_NOT_CONFIGURED")
    body = {
        "model": "qwen3-tts-flash",
        "input": {"text": text, "voice": "Cherry", "language_type": language_type},
    }
    request = urllib.request.Request(
        TTS,
        data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=60, direct=True) as response:
        payload = json.load(response)
    url = ((payload.get("output") or {}).get("audio") or {}).get("url")
    if not url:
        raise RuntimeError("TTS_FAILED")
    with urlopen(url, timeout=30, direct=True) as response:
        return response.read(), response.headers.get("Content-Type") or "audio/mpeg"


def split_speech(text, limit=480):
    text = " ".join(str(text or "").split())
    if not text:
        return []
    parts = []
    while text:
        if len(text) <= limit:
            parts.append(text)
            break
        cut = max(text.rfind("。", 0, limit), text.rfind("！", 0, limit), text.rfind("？", 0, limit), text.rfind(".", 0, limit))
        if cut < limit // 3:
            cut = limit
        else:
            cut += 1
        parts.append(text[:cut].strip())
        text = text[cut:].strip()
    return [part for part in parts if part]
