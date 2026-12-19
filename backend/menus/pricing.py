import re

UZS_WORD = re.compile(r"so['’ʻʼ`]?m|сўм|сум|\buzs\b|\bsom\b", re.I)
UNIT = re.compile(r"(?:/|\bper\b|\beach\b|每)\s*(?:kg|g|公斤|千克|克|100\s*g)", re.I)
RANGE = re.compile(r"[-–—~～至到]")
OTHER = re.compile(r"[£$€¥円元]|GBP|USD|EUR|JPY|CNY|RMB", re.I)
WEIGHT = re.compile(
    r"^(\d+(?:[.,]\d+)?)\s*(?:kg|кг|gr|гр|g|г|公斤|千克|克)\s+"
    r"(\d{1,3}(?:\.\d{3})+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)\s+"
    r"(?:so['’ʻʼ`]?m|сўм|сум|uzs|som)\s*$",
    re.I,
)
NUMBER = re.compile(r"\d{1,3}(?:\.\d{3})+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+")
BARE = re.compile(r"^\d{1,3}(?:(?:\.|[ \u00a0\u202f])\d{3})+$")
TAIL = re.compile(r"(?:^|\s)(\d{1,3}(?:(?:\.|[ \u00a0\u202f])\d{3})+)\s*$")
ALREADY = re.compile(r"约\s*[\d.]+\s*元")


def digits(text):
    return re.sub(r"[ \u00a0\u202f.]", "", text).lstrip("0") or "0"


def classify(raw):
    if not isinstance(raw, str) or not UZS_WORD.search(raw):
        return None
    nums = list(NUMBER.finditer(raw))
    if len(nums) >= 2 and RANGE.search(raw[nums[0].start():nums[1].start()]):
        return {"kind": "range"}
    if UNIT.search(raw):
        return {"kind": "conditional"}
    weighted = WEIGHT.match(raw)
    if weighted:
        return {"kind": "fixed", "amount": digits(weighted.group(2))}
    if len(nums) != 1:
        return {"kind": "unknown"}
    return {"kind": "fixed", "amount": digits(nums[0].group(0))}


def bare_thousands(raw):
    text = str(raw).strip()
    if not BARE.match(text):
        return None
    return {"kind": "fixed", "amount": digits(text)}


def amount_in_text(text):
    if not isinstance(text, str) or OTHER.search(text):
        return None
    parsed = classify(text) or bare_thousands(text.strip())
    if parsed and parsed.get("kind") == "fixed":
        return parsed["amount"]
    if parsed:
        return None
    tail = TAIL.search(text)
    return digits(tail.group(1)) if tail else None


def to_cny(amount, rates):
    per = (rates or {}).get("perCny", {}).get("UZS")
    if amount is None or not per:
        return None
    scale = 6
    rate_whole, _, rate_frac = str(per).partition(".")
    amount_whole, _, amount_frac = str(amount).partition(".")
    rate_int = int(rate_whole + rate_frac.ljust(scale, "0")[:scale])
    amount_int = int(amount_whole + amount_frac.ljust(scale, "0")[:scale])
    if rate_int <= 0:
        return None
    cents = (amount_int * 100 + rate_int // 2) // rate_int
    return f"{cents // 100}.{cents % 100:02d}"


def enrich_price(price, status):
    if not price or status == "disputed":
        return price, status
    raw = price.get("raw_text")
    if isinstance(raw, str) and not OTHER.search(raw):
        parsed = classify(raw) or bare_thousands(raw)
        if parsed and parsed.get("kind") == "fixed":
            return {**price, "kind": "fixed", "amount": parsed["amount"], "printed_currency": "UZS", "raw_text": raw}, "confirmed"
        if parsed:
            return {
                **price,
                "kind": "range" if parsed.get("kind") == "range" else "unknown",
                "amount": None,
                "printed_currency": "UZS",
                "raw_text": raw,
            }, "unknown" if status == "confirmed" else status
    return price, status


def with_cny_note(text, rates):
    if not isinstance(text, str) or not text:
        return text
    parts = []
    for segment in text.split(" · "):
        if ALREADY.search(segment):
            parts.append(segment)
            continue
        quote = to_cny(amount_in_text(segment), rates)
        parts.append(f"{segment}（约 {quote} 元）" if quote else segment)
    return " · ".join(parts)


def price_item(item, rates):
    ordering = item.get("ordering") or {}
    combinations = []
    for combo in ordering.get("combinations") or []:
        price, status = enrich_price(combo.get("original_price"), combo.get("price_status"))
        if status == "confirmed" and price and price.get("kind") == "fixed":
            quote = to_cny(price.get("amount"), rates) if price.get("printed_currency") == "UZS" else None
            if quote:
                price = {**price, "cny_amount": quote, "fx_as_of": (rates or {}).get("asOf")}
        combinations.append({**combo, "original_price": price, "price_status": status})
    note = item.get("display_note")
    if note:
        note = {
            "original": with_cny_note(note.get("original"), rates),
            "chinese": with_cny_note(note.get("chinese"), rates),
        }
    return {**item, "display_note": note, "ordering": {**ordering, "combinations": combinations}}


def price_result(result, rates):
    if not result:
        return result
    items = [price_item(item, rates) for item in result.get("items") or []]
    return {**result, "items": items}
