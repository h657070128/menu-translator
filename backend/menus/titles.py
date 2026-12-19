import re

GENERIC = re.compile(
    r"^(menu|main menu|меню|menyu|asosiy menyu|菜单|主菜单|周四菜单|菜单翻译|未命名菜单|untitled|thursday|星期四|payshanba)$",
    re.I,
)


def is_generic(value):
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    return not text or bool(GENERIC.match(text))


def restaurant_name(result):
    title = (result or {}).get("menu_title")
    original = None
    if isinstance(title, str):
        original = title
    elif isinstance(title, dict):
        original = title.get("original") or title.get("text")
    if isinstance(original, str) and not is_generic(original):
        return original.strip()[:255]
    return None


def display_title(record):
    name = restaurant_name(record.result)
    if name:
        return name
    stored = (record.title or "").strip()
    if stored and not is_generic(stored):
        return stored[:255]
    return "未命名菜单"


def needs_place(record):
    return restaurant_name(record.result) is None and is_generic(record.title)
