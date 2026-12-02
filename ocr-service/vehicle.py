"""Optional vehicle class from the image: COCO-pretrained YOLOv8 mapped to toll rate classes.

Enabled when `ultralytics` is installed (pip install -r requirements-vehicle.txt); otherwise
detect_vehicle_class returns None and the OCR service works as before. The weights file
(VEHICLE_MODEL, default yolov8n.pt) downloads on first use.
"""
import os

# COCO label -> rate class. LCV cannot be told apart from TRUCK by COCO, so trucks map to TRUCK.
COCO_TO_RATE = {'car': 'CAR', 'motorcycle': 'TWO_WHEELER', 'bus': 'BUS', 'truck': 'TRUCK'}
MIN_CONFIDENCE = 0.35

_model = None
_unavailable = False


def _load():
    global _model, _unavailable
    if _model is None and not _unavailable:
        try:
            from ultralytics import YOLO
            _model = YOLO(os.environ.get('VEHICLE_MODEL', 'yolov8n.pt'))
        except Exception as e:  # missing package or weights: feature off, OCR still works
            print(f'vehicle classifier disabled: {e}')
            _unavailable = True
    return _model


def pick_rate_class(detections):
    """detections: [(coco_label, confidence, box_area)]. Largest confident vehicle wins."""
    vehicles = [d for d in detections if d[0] in COCO_TO_RATE and d[1] >= MIN_CONFIDENCE]
    if not vehicles:
        return None
    return COCO_TO_RATE[max(vehicles, key=lambda d: d[2])[0]]


def detect_vehicle_class(image_bgr):
    model = _load()
    if model is None:
        return None
    result = model(image_bgr, verbose=False)[0]
    names = result.names
    detections = [
        (names[int(c)], float(conf), float((x2 - x1) * (y2 - y1)))
        for (x1, y1, x2, y2), conf, c in zip(result.boxes.xyxy.tolist(), result.boxes.conf.tolist(), result.boxes.cls.tolist())
    ]
    return pick_rate_class(detections)
