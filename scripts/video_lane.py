"""Video camera stand-in: read plates from a video file (or a camera index) and post lane events.

Usage: python scripts/video_lane.py datasets/videos/clip.mp4 [--every 10] [--class CAR]
       python scripts/video_lane.py 0          # first webcam / OBS Virtual Camera
Env: API_BASE (http://localhost:3001), OPERATOR_USER / OPERATOR_PASS (operator / op123), LANE_ID (1).
A plate must read identically in --confirm consecutive sampled frames (filters OCR misreads);
then it becomes one lane event, and the same plate is ignored for --cooldown seconds.
"""
import argparse
import json
import os
import sys
import time
import urllib.request

import cv2

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'ocr-service'))
from main import recognise  # noqa: E402

API = os.environ.get('API_BASE', 'http://localhost:3001')


def post(path, body, token=None):
    req = urllib.request.Request(API + path, json.dumps(body).encode(), {'Content-Type': 'application/json'})
    if token:
        req.add_header('Authorization', f'Bearer {token}')
    with urllib.request.urlopen(req) as res:
        return json.load(res)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('source', help='video file path, or a camera index like 0')
    ap.add_argument('--every', type=int, default=10, help='run OCR on every N-th frame')
    ap.add_argument('--cooldown', type=float, default=30, help='seconds before the same plate can trigger again')
    ap.add_argument('--confirm', type=int, default=2, help='identical reads needed in a row before posting')
    ap.add_argument('--class', dest='vehicle_class', default='CAR', help='used when no vehicle class is detected')
    ap.add_argument('--dry-run', action='store_true', help='print plates, do not call the API')
    args = ap.parse_args()

    cap = cv2.VideoCapture(int(args.source) if args.source.isdigit() else args.source)
    if not cap.isOpened():
        sys.exit(f'Cannot open video source {args.source}')

    token = None
    if not args.dry_run:
        token = post('/api/auth/login', {'username': os.environ.get('OPERATOR_USER', 'operator'),
                                         'password': os.environ.get('OPERATOR_PASS', 'op123')})['token']
    lane = int(os.environ.get('LANE_ID', '1'))
    last_seen = {}
    candidate, streak = None, 0
    frame_no = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        frame_no += 1
        if frame_no % args.every:
            continue
        result = recognise(cv2.imencode('.jpg', frame)[1].tobytes(), save_evidence=not args.dry_run)
        plate = result['plate_number'] if result['matched'] else None
        streak = streak + 1 if plate and plate == candidate else 1
        candidate = plate
        if not plate or streak < args.confirm or time.time() - last_seen.get(plate, 0) < args.cooldown:
            continue
        last_seen[plate] = time.time()
        if args.dry_run:
            print(f'frame {frame_no}: {plate} {result["vehicle_class"] or ""}')
            continue
        vehicle_class = result['vehicle_class'] or args.vehicle_class  # camera class when the model is installed
        txn = post('/api/lanes/event', {'laneId': lane, 'vehicleClass': vehicle_class,
                                        'vehicleNumber': plate, 'evidenceRef': result['evidence_ref']}, token)
        print(f'frame {frame_no}: {plate} -> transaction {txn["id"]} {txn["status"]}')
    cap.release()


if __name__ == '__main__':
    main()
