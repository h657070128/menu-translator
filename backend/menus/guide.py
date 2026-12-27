import base64
import io
import logging

from PIL import Image

from .qwen import FLASH, OMNI, OPENAI_MODELS, chat, parse_json, split_speech, tts_chunk

logger = logging.getLogger(__name__)

LANGS = {"zh": "中文", "en": "英语", "uz": "乌兹别克语"}


def jpeg_bytes(raw):
    image = Image.open(io.BytesIO(raw)).convert("RGB")
    image.thumbnail((1600, 1600))
    output = io.BytesIO()
    image.save(output, format="JPEG", quality=85)
    return output.getvalue()


def image_part(raw):
    data = base64.b64encode(jpeg_bytes(raw)).decode("ascii")
    return {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + data}}


def tour_story(image_bytes, note, model=FLASH):
    prompt = (
        "你在给一个7岁孩子讲眼前这张照片。孩子对历史很感兴趣，尤其关心同一时期的中国历史和世界历史。"
        "语气认真、清楚，不要幼稚卖萌，也不要堆砌形容词。\n"
        "先根据照片识别这是什么：建筑、遗址、文物、说明牌，或英文/乌兹别克文/其他文字。用户补充："
        + (note.strip() or "无")
        + "\n写一段中文讲解，侧重历史。从照片里看得到的内容出发，联系周边地区、当时的帝国或政权，以及古代中国。"
        "可以联系的对象包括波斯、希腊化世界、贵霜、突厥、阿拉伯帝国、蒙古、帖木儿，以及汉、唐和丝绸之路，但必须跟照片内容有关。\n"
        "尽量写出具体年代，并多次使用“公元xxx年”这种说法。不确定时说大约，不要编造照片没有依据的细节。\n"
        "只返回 JSON：{\"title\":\"短标题\",\"story\":\"讲解正文\"}。正文 500 到 900 字。"
    )
    text = chat(model, [{
        "role": "user",
        "content": [{"type": "text", "text": prompt}, image_part(image_bytes)],
    }], timeout=120)
    data = parse_json(text)
    title = str(data.get("title") or "景点讲解").strip()[:255]
    story = str(data.get("story") or "").strip()
    if not story:
        raise ValueError("EMPTY_STORY")
    logger.info("tour story ready title=%s chars=%s model=%s", title, len(story), model)
    return {"title": title, "story": story}


def tour_followup(image_bytes, story, note, followups, question, model=FLASH):
    history = []
    for item in followups or []:
        asked = str(item.get("question") or "").strip()
        answered = str(item.get("answer") or "").strip()
        if asked and answered:
            history.append("问：" + asked + "\n答：" + answered)
    prompt = (
        "你在继续给一个7岁孩子讲这张照片。孩子对历史很感兴趣，尤其关心同一时期的中国历史和世界历史。"
        "语气认真、清楚，不要幼稚卖萌。\n"
        "先前讲解：\n" + (story or "") + "\n"
        "用户当初补充：" + ((note or "").strip() or "无") + "\n"
        + (("已经问过：\n" + "\n\n".join(history) + "\n") if history else "")
        + "现在的追问：" + question.strip() + "\n"
        "请根据照片和先前讲解回答。侧重历史，尽量写出具体年代，并使用“公元xxx年”。"
        "不确定时说大约，不要编造照片没有依据的细节。\n"
        "只返回 JSON：{\"answer\":\"回答正文\"}。正文 120 到 400 字。"
    )
    content = [{"type": "text", "text": prompt}]
    if image_bytes:
        content.append(image_part(image_bytes))
    data = parse_json(chat(model, [{"role": "user", "content": content}], timeout=120))
    answer = str(data.get("answer") or "").strip()
    if not answer:
        raise ValueError("EMPTY_ANSWER")
    logger.info("tour followup ready chars=%s model=%s", len(answer), model)
    return answer


def target_for(source):
    return "uz" if source == "zh" else "zh"


def translate_text(text, source, target=None, model=FLASH):
    source = source if source in LANGS else "uz"
    target = target if target in LANGS else target_for(source)
    prompt = (
        f"把下面的{LANGS[source]}翻译成{LANGS[target]}。保留专有名词。只返回 JSON："
        '{"original":"原文","translation":"译文","source_lang":"%s","target_lang":"%s"}\n'
        "原文：\n%s"
    ) % (source, target, text)
    data = parse_json(chat(model, [{"role": "user", "content": prompt}], timeout=60))
    return normalize_translation(data, text, source, target)


def translate_image(image_bytes, target="zh", model=FLASH):
    target = target if target in LANGS else "zh"
    prompt = (
        "读出图片里所有可见文字，包括乌兹别克语、英语、俄语或中文。先给出原文，再翻译。"
        f"如果原文主要是中文，翻译成乌兹别克语；否则翻译成{LANGS.get(target, '中文')}。"
        "只返回 JSON：{\"original\":\"原文\",\"translation\":\"译文\",\"source_lang\":\"uz|en|zh\",\"target_lang\":\"uz|en|zh\"}。"
        "如果没有文字，original 和 translation 都写“没有读到文字”。"
    )
    data = parse_json(chat(model, [{
        "role": "user",
        "content": [{"type": "text", "text": prompt}, image_part(image_bytes)],
    }], timeout=120))
    source = data.get("source_lang") if data.get("source_lang") in LANGS else "uz"
    wanted = "uz" if source == "zh" else target
    return normalize_translation(data, data.get("original") or "", source, data.get("target_lang") or wanted)


def translate_audio(audio_bytes, audio_format, source, model=OMNI):
    source = source if source in LANGS else "uz"
    target = target_for(source)
    if model in OPENAI_MODELS:
        heard = translate_audio(audio_bytes, audio_format, source, OMNI)
        original = heard.get("original") or ""
        if not original:
            return heard
        translated = translate_text(original, source, target, model)
        translated["original"] = original
        logger.info("translate audio via omni then %s chars=%s", model, len(original))
        return translated
    data_url = "data:audio/%s;base64,%s" % (audio_format, base64.b64encode(audio_bytes).decode("ascii"))
    prompt = (
        f"这段音频是{LANGS[source]}。请先逐字转写，再翻译成{LANGS[target]}。"
        "如果听不清，original 写听到的内容，translation 写对应翻译。"
        "只返回 JSON：{\"original\":\"原文\",\"translation\":\"译文\"}。"
    )
    text = chat(model, [{
        "role": "user",
        "content": [
            {"type": "input_audio", "input_audio": {"data": data_url, "format": audio_format}},
            {"type": "text", "text": prompt},
        ],
    }], timeout=90, extra={"modalities": ["text"]})
    data = parse_json(text)
    return normalize_translation(data, data.get("original") or "", source, target)


def normalize_translation(data, fallback, source, target):
    original = str(data.get("original") or fallback or "").strip()
    translation = str(data.get("translation") or "").strip()
    if not original and not translation:
        raise ValueError("EMPTY_TRANSLATION")
    return {
        "original": original,
        "translation": translation,
        "source_lang": source if source in LANGS else "uz",
        "target_lang": target if target in LANGS else "zh",
    }


def speak(text, lang):
    language_type = {"zh": "Chinese", "en": "English"}.get(lang, "Auto")
    chunks = split_speech(text)
    if not chunks:
        raise ValueError("EMPTY_TEXT")
    audio = b""
    content_type = "audio/mpeg"
    for chunk in chunks:
        piece, content_type = tts_chunk(chunk, language_type)
        audio += piece
    logger.info("tts ready lang=%s chars=%s bytes=%s", lang, len(text), len(audio))
    return audio, content_type
