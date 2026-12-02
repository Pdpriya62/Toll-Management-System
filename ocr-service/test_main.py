import sys
import types

sys.modules.setdefault("pytesseract", types.ModuleType("pytesseract"))  # binary not needed for regex tests

from main import INDIAN_PLATE_PATTERN, clean_plate_text


def find(raw):
    m = INDIAN_PLATE_PATTERN.search(clean_plate_text(raw))
    return m.group(0) if m else None


def test_clean_plate():
    assert find("MH12AB1234") == "MH12AB1234"


def test_plate_inside_ocr_noise():
    assert find("IND | MH 12 AB 1234 .") == "MH12AB1234"
    assert find("xKA01A1234z") == "KA01A1234"


def test_no_plate():
    assert find("HELLO") is None
