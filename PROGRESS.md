# TollEase — Progress

Single checklist for the project. Tick an item only when it is done and verified. Add a line to the log at the bottom for each session.

Environment note (2026-12-02): this Windows machine has no Docker, no PostgreSQL and no Tesseract on PATH. Items that need a live database or OCR binary are marked **(blocked: env)** until one is installed. Backend tests mock `src/config/db.js`, so they run without a database.

### P0 — broken / unsafe
- [x] Merge duplicate schema (`config/init-db.js` deleted; `models/schema.js` now has `users.full_name`, `transactions.updated_at`, `transactions.shift_id`, `shifts`, `audit_log.entity_type/entity_id`, seed users).
- [x] Lock account creation: public `/register` removed; `GET/POST /api/auth/users` supervisor-only, password min 8 chars. Tests in `backend/test/auth.test.js` (`npm test`).
- [x] `JWT_SECRET` and `DB_PASSWORD` come from `.env` only (`.env.example`, `backend/.env.example`); backend throws on startup if `JWT_SECRET` is missing; compose refuses to start without both. Old hardcoded values remain in git history but are no longer used.
- [x] CORS limited to `CORS_ORIGIN` (default `http://localhost:5173`, comma-separated) in backend, Socket.io and ocr-service.
- [x] Add routes the frontend called but backend lacked: `/api/auth/change-password`, `GET/POST /api/auth/users`. (No UI uses them yet — add a user-management page.)
- [x] Backend smoke run on real SQL: `backend/test/smoke.test.js` runs schema, seed, login, shift open/close, lane events, transitions to `SETTLED`, reports and CSV against PGlite (in-process Postgres). Found and fixed: `GET /lanes/:id/transactions` 500 (ambiguous `lane_id`/`status`), transactions never got `plaza_id` (daily report and CSV were empty).
- [ ] **(blocked: Docker not installed)** `docker compose up` itself. Everything it runs was run locally instead (PostgreSQL 19 and Tesseract 5.5 via scoop): backend, frontend, live Socket.io, simulator, OCR, browser e2e (`scripts/e2e_ui.py`, 20 steps). Not exercised: Dockerfiles, nginx config, compose wiring.

### P1 — half-built features
- [x] Shift endpoints in `routes/shifts.js`: `POST /api/shifts/open`, `GET /api/shifts/current`, `POST /api/shifts/:id/close` (declared vs system cash/QR, variance). One open shift per operator (partial unique index). New transactions get `shift_id` of the operator's open shift. Tests in `test/shifts.test.js`. SQL verified by the PGlite smoke test.
- [x] Shift UI in operator console (`ShiftPanel` in `OperatorLane.jsx`): open, close with declared cash/QR, shows variance. Builds; not clicked through in a browser yet. Lane status badge fixed (`OPEN` vs `open`).
- [x] OCR wired into the operator console (`components/PlateCapture.jsx`): photo upload or camera capture fills the plate and sends `evidence_ref` with the lane event. Verified in the browser e2e.
- [x] Fix OCR regex: `INDIAN_PLATE_PATTERN` unanchored so plates inside OCR noise still match. Tests: `cd ocr-service && python -m pytest`.
- [x] Immutable audit log: trigger in `schema.js` rejects UPDATE, DELETE and TRUNCATE on `audit_log` (tested in `smoke.test.js`). A DB superuser can still drop it.
- [x] Input validation: `middleware/validate.js` (no new dependency) on lane, transaction, shift, rate and vehicle routes; bad input is 400, not 500. Plates normalized to `A-Z0-9` so spaced/lowercase plates match the blacklist. Unknown vehicle class is 400. Rates PATCH/DELETE now roll back before 404. Reports and auth routes not covered yet.
- [x] Plaza and lane management: `routes/plazas.js` (list with lanes, create/rename plaza, add lane, open/close lane; supervisor only, audited) and a Plazas page. Lane events on closed or unknown lanes are refused. Operator lane selector and Rates plaza dropdown now use real plazas (the dropdown and the rate table's plaza column were blank). No delete: close lanes instead.
- [x] Exceptions list on supervisor dashboard: `GET /api/transactions?status=EXCEPTION` (supervisor only), Resolve (to `SETTLED`) and Void (confirm dialog). Lane cards now show real revenue (was `count * 50`).
- [x] Move `PATCH /api/lanes/:id/transition` to `/api/transactions/:id/transition` (`routes/transactions.js`); frontend `api.js` and simulator updated.

### P1b — camera / vision (dataset-driven)
- [x] Download test datasets (`scripts/fetch_datasets.py`).
- [x] OpenCV plate localisation in `ocr-service` (bilateral, Canny, 4-corner contour with plate aspect ratio), Tesseract `--psm 7` over 3 preprocessing variants, layout-aware fix for O/0, I/1, B/8 confusions; returns `bbox`. Falls back to the whole image when the crop does not read.
- [ ] Better plate detection: contour localisation hits only 9.5% of plates in `datasets/scenes` (IoU >= 0.5). Use a trained plate detector (e.g. YOLO plate model) if camera scenes matter.
- [x] Plate crop saved to `EVIDENCE_DIR/<uuid>.jpg` (default `ocr-service/evidence/`, compose mounts `./evidence`), returned as `evidence_ref`. Uploads capped at 10 MB.
- [x] Simulator camera mode: `PLATE_IMAGES=../datasets/synthetic node simulate.js` picks an image, reads it via `/ocr`, posts the lane event with the plate and `evidence_ref`; blacklist hits stop at EXCEPTION.
- [x] Video source `scripts/video_lane.py <file|camera index>`: samples every N frames, needs 2 identical reads in a row (filters misreads), cooldown per plate, posts lane events with evidence. Tested on a video built from synthetic plates; no real clips downloaded.
- [x] Browser camera (`getUserMedia`, works with webcam / OBS virtual camera / phone-as-webcam) + upload fallback; nginx `location /ocr/` and Vite dev proxy to the OCR service.
- [x] Vehicle class from image: optional `ocr-service/vehicle.py` (YOLOv8n COCO via `requirements-vehicle.txt`; off if not installed). car/motorcycle/bus/truck map to CAR/TWO_WHEELER/BUS/TRUCK (LCV not separable). `/ocr` returns `vehicle_class`; operator console pre-selects it and asks for confirmation if the operator charges a different class; `video_lane.py` uses it. Mismatch is not stored on the transaction.
- [x] Accuracy script `scripts/ocr_accuracy.py`: on 60 distinct plates, exact match 13.3% before tuning, 31.7% after; character accuracy 66.4%. `--scenes` measures localisation (9.5%). Tesseract is the ceiling; a trained OCR model (EasyOCR/PaddleOCR) is the next step if accuracy matters.
- [x] Synthetic plate generator `scripts/synth_plates.py` (fake numbers, tilt/blur/lighting/noise). OCR exact match on 60 synthetic plates: 71.7%.
- [x] Demo seed (`SEED_DEMO=true`): blacklist `DL90TM2737`, exempt `GJ29A8807`, both synthetic plates from `synth_plates.py` default seed (real dataset plates kept out for privacy).

### P2 — quality
- [x] `VOIDED` transactions excluded from daily report, lane summary and lane daily summary (counts and revenue). CSV export still lists them with their status.
- [x] Business day is `APP_TZ` (default `Asia/Kolkata`, `config/time.js`): DB session timezone set on the pool, report defaults use `today()`, frontend uses the browser's local date. Rows written before this change were stored in the DB server's timezone (UTC in Docker) and read 5h30 early.
- [x] Tests: `TRANSITIONS`, `calculateFee`, role guards (operator gets 403 on `POST /api/rates`). In `backend/test/transactions.test.js`.
- [x] GitHub Actions CI (`.github/workflows/ci.yml`): backend `npm test`, frontend `npm run build`, OCR `pytest`. No linter configured yet. Not run on GitHub yet (nothing pushed).
- [x] Migrations: `backend/migrations/*.sql` applied once each, in order, at startup (`initSchema`, ~30 lines, no new dependency, advisory lock, `schema_migrations` table). `001_baseline.sql` is the old schema and was adopted by an existing DB. Forward-only.
- [x] Rate limit `/api/auth/login`: 10 failed tries per IP+username per 15 min, then 429 (in-memory).
- [x] `VITE_API_BASE` passed as Docker build arg (`frontend/Dockerfile` `ARG`, compose `build.args`).
- [x] Rename `README (2).md` to `README.md`; document real run steps, logins and tests.

- [x] Socket.io: handshake needs a valid JWT (live events carry plates); `join_supervisor` only for supervisors; lane events now also reach the supervisor room (the dashboard never live-updated before). Tests in `test/socket.test.js`.

### P3 — HLD stretch
- [x] Blacklist and exempt enforced on `POST /api/lanes/event`: blacklisted plate is created as `EXCEPTION` with `exception_reason` (operator sees alert; only a supervisor can settle or void an `EXCEPTION`); listed exempt plate becomes `EXEMPT` with fee 0; `EXEMPT` refused for unlisted plates. Operator card gets a "Next vehicle" button (the form never came back before) and a `React.Fragment` crash fix.
- [x] Offline queue: when Postgres is unreachable `POST /api/lanes/event` appends to `backend/offline-queue.jsonl` and returns 202; a 5 s loop replays in order on reconnect with the original time; `transactions.event_id` (migration 005) makes replay idempotent; rule failures go to `.failed`. Auth falls back to signed token claims while the DB is down (a deleted user keeps access until token expiry, 8 h). Added `pool.on('error')` (Postgres restart used to crash Node). Tested by stopping real Postgres mid-run: 2 events queued, replayed on restart.
- [x] Monthly pass and return journey (`migrations/004_passes_returns.sql`): active pass for plate + class + plaza records `PASS` at fee 0; return within 24 h of a paid, non-voided single trip at the same plaza and class costs 50% (`return_of_id`, each trip returned once). Precedence: exempt, pass, return, normal. Passes page sells/deactivates; operator card shows pass and return badges. Pass sale price is stored but not yet in revenue reports.
- [x] Device health: `migrations/002_devices.sql`, `POST /api/devices/heartbeat`, `GET /api/devices` (offline after 30 s without heartbeat), Devices page (polls every 5 s). Simulator reports camera/RFID/barrier every 10 s.
- [x] FASTag mock wallet: `migrations/003_fastag.sql`; FASTAG lane event debits the wallet in the same DB transaction (declined if no tag or low balance; blacklist hits not charged); VOIDED refunds; supervisor issues tags and tops up (`/api/fastag`, FASTag page); every wallet change audited. Simulator falls back to CASH on decline.

## Log
- 2026-12-02: Created PROGRESS.md from the CLAUDE.md TODO. Started on P1/P2 items that can be tested without a database.
- 2026-12-02: Done: OCR regex, transition route move, state-machine/role tests, login rate limit, VITE build arg, README, shift endpoints. 19 backend + 3 OCR tests pass. Nothing run against real Postgres (none installed).
- 2026-12-02 (cont.): Added PGlite real-SQL smoke test. Fixed: ambiguous columns in lane transactions (500), missing `plaza_id` on transactions (empty reports), frontend build broken by a JSX error in `SupervisorReports.jsx`, rates 404 without rollback. Done: audit log trigger, input validation, exceptions list. 23 backend tests pass; frontend `vite build` passes.
- 2026-12-02 (cont. 2): Decisions from the owner: blacklist hit = EXCEPTION, EXEMPT only for listed plates at fee 0, VOIDED excluded from revenue, business day in Asia/Kolkata. Implemented with tests (24 pass). Also added shift UI, CI workflow. Frontend changes build but have not been clicked through in a browser.
- 2026-12-02 (cont. 3): Installed PostgreSQL + Tesseract (scoop) and ran the full stack locally. Found and fixed: no page except login ever rendered (missing child routes), supervisor dashboard never live-updated and sockets had no auth, Postgres restart crashed the backend, rates plaza dropdown blank. Done: migrations, OCR localisation/correction/evidence, OCR in operator console (camera + upload), simulator OCR mode, video source, synthetic plates, accuracy script, YOLO vehicle class, demo seed, plaza/lane management, device health, FASTag wallet, monthly pass + return journey, offline queue. 31 backend tests, 5 OCR tests, 20-step browser e2e pass. Open: Docker run, better plate detector/OCR model.
