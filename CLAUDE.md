# TollEase — Mini Toll Management System

Scaled-down build of the Enterprise TMS HLD (`../Enterprise_TMS_High_Level_Design (2).pdf`, workflow in `../TMS_Application_Workflow_v2.pdf`). Scope: one plaza, one lane, two roles (`operator`, `supervisor`).

## Layout
- `backend/` — Express + PostgreSQL + Socket.io (ES modules). Entry `src/index.js`.
  - Schema: `backend/migrations/NNN_name.sql`, applied in order on startup by `initSchema` in `src/models/schema.js` (recorded in `schema_migrations`). Never edit an applied migration; add a new file. Seed data: `seedData` in the same file.
  - Transaction state machine and fee lookup: `src/services/fee.js` (`TRANSITIONS`). Lane rules (blacklist, exempt, pass, return journey, FASTag): `src/services/laneEvent.js`. Offline queue/replay: `src/services/offlineQueue.js`.
  - Routes: auth, lanes, transactions, shifts, plazas, rates, reports, vehicles, fastag, passes, devices (`src/routes/`).
  - Tests: `npm test`; `test/smoke.test.js` runs real SQL on PGlite (in-process Postgres), no DB needed.
  - Audit writes: `src/services/audit.js` (`entity_type`, `entity_id`).
  - Auth: `src/middleware/auth.js` (`authMiddleware`, `roleMiddleware`).
- `frontend/` — React + Vite + Tailwind + Recharts. API client `src/services/api.js`.
- `device-simulator/simulate.js` — fires mock lane events at the API; `PLATE_IMAGES=<dir>` reads plates through OCR instead.
- `ocr-service/main.py` — FastAPI + OpenCV + Tesseract plate OCR on port 8001; saves crops to `evidence/`. Used by the operator console (`/ocr/` proxy), the simulator and `scripts/video_lane.py`.
- `scripts/` — `synth_plates.py` (fake plates), `ocr_accuracy.py`, `video_lane.py`, `e2e_ui.py` (Playwright walkthrough).
- `docker-compose.yml` — postgres, backend (3001), frontend/nginx (5173), ocr-service (8001).

## Run
First copy `.env.example` to `.env` (for compose) and `backend/.env.example` to `backend/.env` (for local backend), then fill in `JWT_SECRET` and `DB_PASSWORD`.
```bash
docker compose up --build          # everything
# or locally:
cd backend && npm install && npm run dev
cd frontend && npm install && npm run dev
cd device-simulator && npm install && node simulate.js
```
Dev logins (seeded in `schema.js`): `supervisor` / `admin123`, `operator` / `op123`.

Schema changes go in a new `backend/migrations/NNN_*.sql` file; the backend applies pending ones at startup.

## Datasets (no real cameras — recorded data stands in for them)
`datasets/` is gitignored. Rebuild with `pip install huggingface_hub pandas pyarrow && python scripts/fetch_datasets.py`.
- `datasets/plates/` — 1,709 Indian plate images + `labels.csv` (`file, plate_text, xmin, ymin, xmax, ymax`). Source: Hugging Face `zenitsu09/indian-number-plate` (no licence stated — local testing only, do not redistribute). Many images are 3 augmented copies of one plate.
- `datasets/scenes/` — 882 vehicle/road photos with plate boxes in `_annotations.coco.json`. Source: `keremberke/license-plate-object-detection` test split (Roboflow "Vehicle Registration Plates", CC BY 4.0, mostly non-Indian plates).
- Vehicle class detection needs no dataset: use a COCO-pretrained YOLOv8 (`car`, `bus`, `truck`, `motorcycle`).
- Videos: not downloaded (Pexels/Pixabay need manual download or an API key). Put clips in `datasets/videos/`.

Camera stand-ins: image folder (simulator), video file (`cv2.VideoCapture`), webcam / OBS Virtual Camera / phone-as-webcam (browser `getUserMedia`).

Privacy: real plate numbers are personal data. Keep dataset images out of git, README and screenshots; use synthetic plates for anything published.

## Conventions
- Transaction statuses, payment modes and vehicle classes are UPPERCASE (`INITIATED`, `CASH`, `CAR`).
- Status changes go through `transitionTransaction` only; every change writes an audit row.

## TODO
Checklist and session log live in `PROGRESS.md`. Update it when an item is done.

## History
Older attempts (`toll/` static HTML prototype, `toll.2/` admin+transporter portal with FastAPI auth) and the duplicate HLD `.docx` were moved to the Windows Recycle Bin on 2026-11-12.
