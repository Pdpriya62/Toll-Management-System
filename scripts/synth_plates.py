"""Generate synthetic Indian number plates (fake numbers, safe to publish).

Usage: python scripts/synth_plates.py [--count N] [--out DIR] [--seed S]
Writes DIR/plate_XXXXX.jpg and DIR/labels.csv (file, plate_text). Default DIR: datasets/synthetic.
Each plate gets random tilt, blur, brightness and noise so OCR sees something camera-like.
"""
import argparse
import csv
import os
import random

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATES = ['MH', 'DL', 'KA', 'TN', 'GJ', 'UP', 'RJ', 'WB', 'TS', 'KL']
LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ'  # I and O are not issued in series letters
FONTS = [
    'C:/Windows/Fonts/arialbd.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/Library/Fonts/Arial Bold.ttf',
]


def random_plate(rng):
    return (rng.choice(STATES) + f'{rng.randint(1, 99):02d}'
            + ''.join(rng.choice(LETTERS) for _ in range(rng.choice((1, 2))))
            + f'{rng.randint(1, 9999):04d}')


def load_font(size):
    for path in FONTS:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size)


def render(text, rng):
    font = load_font(64)
    left, top, right, bottom = font.getbbox(text)
    w, h = right - left + 60, bottom - top + 40
    plate = Image.new('L', (w, h), 255)
    draw = ImageDraw.Draw(plate)
    draw.rectangle([3, 3, w - 4, h - 4], outline=0, width=4)
    draw.text((30 - left, 20 - top), text, font=font, fill=0)

    # Camera-like damage: tilt, blur, lighting, sensor noise, then downscale.
    plate = plate.rotate(rng.uniform(-6, 6), expand=True, fillcolor=rng.randint(90, 200))
    plate = plate.filter(ImageFilter.GaussianBlur(rng.uniform(0, 1.6)))
    shift = rng.randint(-50, 30)
    plate = plate.point(lambda v: max(0, min(255, v + shift + rng.randint(-25, 25))))
    scale = rng.uniform(0.35, 0.8)
    return plate.resize((int(plate.width * scale), int(plate.height * scale)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--count', type=int, default=200)
    ap.add_argument('--out', default=os.path.join(ROOT, 'datasets', 'synthetic'))
    ap.add_argument('--seed', type=int, default=7)
    args = ap.parse_args()

    rng = random.Random(args.seed)
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, 'labels.csv'), 'w', newline='') as f:
        out = csv.writer(f)
        out.writerow(['file', 'plate_text'])
        for i in range(args.count):
            text = random_plate(rng)
            name = f'plate_{i:05d}.jpg'
            render(text, rng).convert('RGB').save(os.path.join(args.out, name), quality=85)
            out.writerow([name, text])
    print(f'wrote {args.count} plates to {args.out}')


if __name__ == '__main__':
    main()
