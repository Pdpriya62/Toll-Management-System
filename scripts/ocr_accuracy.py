"""Measure plate OCR against datasets/plates/labels.csv.

Usage: python scripts/ocr_accuracy.py [--limit N] [--every K]
       python scripts/ocr_accuracy.py --dir datasets/synthetic --every 1
       python scripts/ocr_accuracy.py --scenes [--limit N]
Needs Tesseract on PATH and ocr-service/requirements.txt installed.
Default: reads datasets/plates (already cropped to the plate), prints exact-match % and character accuracy.
--scenes: runs plate localisation on datasets/scenes photos, prints how often the found box
overlaps a labelled plate (IoU >= 0.5).
Results contain real plate numbers: keep the output local.
"""
import argparse
import csv
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'ocr-service'))
import json  # noqa: E402

import cv2  # noqa: E402
from main import localize_plate, recognise  # noqa: E402

PLATES = os.path.join(ROOT, 'datasets', 'plates')
SCENES = os.path.join(ROOT, 'datasets', 'scenes')


def edit_distance(a, b):
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def iou(a, b):
    """Boxes as (x, y, w, h)."""
    ax1, ay1, ax2, ay2 = a[0], a[1], a[0] + a[2], a[1] + a[3]
    bx1, by1, bx2, by2 = b[0], b[1], b[0] + b[2], b[1] + b[3]
    iw, ih = max(0, min(ax2, bx2) - max(ax1, bx1)), max(0, min(ay2, by2) - max(ay1, by1))
    inter = iw * ih
    union = (ax2 - ax1) * (ay2 - ay1) + (bx2 - bx1) * (by2 - by1) - inter
    return inter / union if union else 0.0


def scenes(limit):
    with open(os.path.join(SCENES, '_annotations.coco.json')) as f:
        coco = json.load(f)
    boxes = {}
    for a in coco['annotations']:
        boxes.setdefault(a['image_id'], []).append(a['bbox'])
    images = [im for im in coco['images'] if im['id'] in boxes][:limit or None]
    found = hit = 0
    for im in images:
        gray = cv2.imread(os.path.join(SCENES, im['file_name']), cv2.IMREAD_GRAYSCALE)
        box = localize_plate(gray)
        found += box is not None
        hit += bool(box) and any(iou(box, b) >= 0.5 for b in boxes[im['id']])
    n = len(images)
    print(f'scene images:      {n}')
    print(f'box proposed:      {found / n:.1%}')
    print(f'box IoU >= 0.5:    {hit / n:.1%}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0, help='stop after N images (0 = all)')
    ap.add_argument('--every', type=int, default=3, help='use every K-th row; the set has 3 augmented copies per plate')
    ap.add_argument('--scenes', action='store_true', help='measure plate localisation on datasets/scenes instead')
    ap.add_argument('--dir', default=PLATES, help='folder with labels.csv (file, plate_text) and images, e.g. datasets/synthetic')
    args = ap.parse_args()
    if args.scenes:
        return scenes(args.limit)

    with open(os.path.join(args.dir, 'labels.csv'), newline='') as f:
        rows = list(csv.DictReader(f))[::args.every]
    if args.limit:
        rows = rows[:args.limit]

    exact = chars = total_chars = 0
    start = time.time()
    for row in rows:
        path = os.path.join(args.dir, 'images', row['file'])
        if not os.path.exists(path):
            path = os.path.join(args.dir, row['file'])
        with open(path, 'rb') as f:
            result = recognise(f.read(), save_evidence=False, detect_class=False)
        truth, got = row['plate_text'].upper(), result['plate_number']
        exact += got == truth
        total_chars += len(truth)
        chars += max(0, len(truth) - edit_distance(got, truth))

    n = len(rows)
    print(f'images:            {n}  ({time.time() - start:.0f}s)')
    print(f'exact match:       {exact / n:.1%}')
    print(f'character accuracy:{chars / total_chars:.1%}')


if __name__ == '__main__':
    main()
