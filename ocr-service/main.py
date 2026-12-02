from fastapi import FastAPI, File, UploadFile, HTTPException
from fastapi.middleware.cors import CORSMiddleware
import cv2
import numpy as np
import pytesseract
import os
import re
import uuid
import uvicorn

from vehicle import detect_vehicle_class

app = FastAPI(title="TollEase OCR Service")

app.add_middleware(
    CORSMiddleware,
    allow_origins=os.environ.get("CORS_ORIGIN", "http://localhost:5173").split(","),
    allow_methods=["*"],
    allow_headers=["*"],
)

# Unanchored: OCR often adds stray characters around the plate.
INDIAN_PLATE_PATTERN = re.compile(r'[A-Z]{2}[0-9]{1,2}[A-Z]{1,2}[0-9]{4}')
TESS_CONFIG = '--psm 7 -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
EVIDENCE_DIR = os.environ.get("EVIDENCE_DIR", os.path.join(os.path.dirname(__file__), "evidence"))
MAX_UPLOAD_BYTES = 10 * 1024 * 1024


def clean_plate_text(text: str) -> str:
    return re.sub(r'[^A-Z0-9]', '', text.upper())


def localize_plate(gray):
    """Return (x, y, w, h) of the most plate-like 4-corner contour, or None."""
    blur = cv2.bilateralFilter(gray, 11, 17, 17)
    edges = cv2.Canny(blur, 30, 200)
    contours, _ = cv2.findContours(edges, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)
    img_area = gray.shape[0] * gray.shape[1]
    for c in sorted(contours, key=cv2.contourArea, reverse=True)[:30]:
        approx = cv2.approxPolyDP(c, 0.018 * cv2.arcLength(c, True), True)
        if len(approx) != 4:
            continue
        x, y, w, h = cv2.boundingRect(approx)
        # Plates are wide and small relative to the photo (Indian plates ~2:1 to ~5:1).
        if 1.5 <= w / max(h, 1) <= 6 and 0.002 * img_area <= w * h <= 0.25 * img_area:
            return x, y, w, h
    return None


# Indian plate layout: state letters, district digits, series letters, 4-digit number.
PLATE_SHAPES = [(2, 2, 2, 4), (2, 2, 1, 4), (2, 1, 2, 4), (2, 1, 1, 4), (2, 2, 3, 4)]
TO_DIGIT = str.maketrans('OQDIZSBGTL', '0001258671')
TO_ALPHA = str.maketrans('0125867', 'OIZSBGT')


def fix_by_layout(text: str):
    """Repair common OCR confusions (O/0, I/1, B/8...) using where letters and digits must be."""
    for shape in PLATE_SHAPES:
        n = sum(shape)
        for start in range(len(text) - n + 1):
            window, out, i = text[start:start + n], '', 0
            for length, kind in zip(shape, 'ADAD'):
                out += window[i:i + length].translate(TO_ALPHA if kind == 'A' else TO_DIGIT)
                i += length
            if re.fullmatch(r'[A-Z]{2}[0-9]{1,2}[A-Z]{1,3}[0-9]{4}', out):
                return out
    return None


def _prepare(gray, height, pad, otsu):
    img = cv2.resize(gray, None, fx=height / gray.shape[0], fy=height / gray.shape[0], interpolation=cv2.INTER_CUBIC)
    if otsu:
        _, img = cv2.threshold(cv2.GaussianBlur(img, (3, 3), 0), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return cv2.copyMakeBorder(img, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=255) if pad else img


def read_plate(gray):
    """Return (plate, raw_text, matched). Variants were picked on datasets/plates (scripts/ocr_accuracy.py)."""
    first_raw, fixed = '', None
    for height, pad, otsu in ((100, 15, True), (100, 0, False), (64, 0, False)):
        raw = pytesseract.image_to_string(_prepare(gray, height, pad, otsu), config=TESS_CONFIG)
        cleaned = clean_plate_text(raw)
        first_raw = first_raw or raw.strip()
        match = INDIAN_PLATE_PATTERN.search(cleaned)
        if match:
            return match.group(0), raw.strip(), True
        fixed = fixed or fix_by_layout(cleaned)
    if fixed:
        return fixed, first_raw, True
    return clean_plate_text(first_raw)[:10], first_raw, False


def recognise(image_bytes: bytes, save_evidence: bool = True, detect_class: bool = True) -> dict:
    image = cv2.imdecode(np.frombuffer(image_bytes, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("Could not decode image")
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)

    bbox = localize_plate(gray)
    plate, raw_text, matched = read_plate(gray[bbox[1]:bbox[1] + bbox[3], bbox[0]:bbox[0] + bbox[2]] if bbox else gray)
    if bbox and not matched:
        # Localisation can pick the wrong rectangle; fall back to the whole image.
        whole = read_plate(gray)
        if whole[2]:
            (plate, raw_text, matched), bbox = whole, None

    evidence_ref = None
    if save_evidence:
        os.makedirs(EVIDENCE_DIR, exist_ok=True)
        evidence_ref = f"{uuid.uuid4()}.jpg"
        crop = image[bbox[1]:bbox[1] + bbox[3], bbox[0]:bbox[0] + bbox[2]] if bbox else image
        cv2.imwrite(os.path.join(EVIDENCE_DIR, evidence_ref), crop)

    return {
        "plate_number": plate,
        "raw_text": raw_text,
        "confidence": 0.8 if matched else 0.5,
        "matched": matched,
        "bbox": {"x": bbox[0], "y": bbox[1], "w": bbox[2], "h": bbox[3]} if bbox else None,
        "evidence_ref": evidence_ref,
        "vehicle_class": detect_vehicle_class(image) if detect_class else None,
    }


@app.get("/health")
async def health():
    return {"status": "ok", "service": "ocr"}


@app.post("/ocr")
async def ocr_plate(file: UploadFile = File(...)):
    if not (file.content_type or '').startswith('image/'):
        raise HTTPException(400, "File must be an image")
    contents = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Image larger than 10 MB")
    try:
        return recognise(contents)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f"OCR processing failed: {e}")


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8001)
