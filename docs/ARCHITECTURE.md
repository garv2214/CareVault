# CareVault Architecture, Trade-offs & Scaling Notes

This document describes how the system fits together, why each layer exists, and
the honest limitations of the current implementation. It is intended to be read
alongside `SETUP.md`.

## 1. System Overview

```
                    ┌──────────────────────────────┐
                    │  React 19 SPA (frontend/)    │
                    │  Patient / Doctor / Admin /  │
                    │  Emergency (Break-Glass)     │
                    └───────────┬──────────────────┘
                                │ REST (Bearer JWT)
                                ▼
        ┌───────────────────────────────────────────────┐
        │  Express 5 API (backend/)                     │
        │  auth · RBAC · encryption · records · AI      │
        │  emergency · appointments · providers · audit  │
        └───────┬───────────────┬───────────────┬───────┘
                │               │               │
                ▼               ▼               ▼
        ┌─────────────┐  ┌─────────────┐  ┌──────────────────┐
        │ Persistence │  │ IPFS        │  │ FastAPI AI       │
        │ JSON/SQLite │  │ Pinata /    │  │ OCR extraction   │
        │ (db/)       │  │ Infura /    │  │ NEWS2 + ML triage│
        └─────────────┘  │ local hash  │  │ /emergency-brief │
                         └─────────────┘  └──────────────────┘
                                │
                                ▼
                    ┌──────────────────────────────┐
                    │ HealthRecord.sol (Hardhat)   │
                    │ access grants · emergency    │
                    │ break-glass · audit log      │
                    └──────────────────────────────┘
```

## 2. Request Flows

### Health record upload
1. Authenticated patient uploads structured vitals or a PDF/image via `/api/health`.
2. `healthController` normalizes clinically relevant fields (`spo2`, `documentCategory`,
   `labMetrics`) and encrypts the payload with AES-256-CBC (`utils/encrypt.js`).
3. The ciphertext is uploaded to IPFS (Pinata / Infura / custom node / `local-<hash>`
   fallback) and a SHA-256 content hash is computed over the plaintext document.
4. The record metadata (`ipfsHash`, `contentHash`) is anchored on-chain through
   `HealthRecord.addRecord` when the blockchain client is available.
5. `GET /api/health` attaches decrypted `vitals` only for callers that pass the
   ownership / on-chain grant / admin checks.

### Emergency evaluation & AI Emergency Clinical Brief
1. `GET /api/health/emergency/:patientId` and `POST /api/health/emergency/trigger`
   enforce the existing auth + ownership / responder / doctor checks.
2. The controller decrypts the patient's records in chronological order, loads active
   medications, and calls the AI service's `POST /emergency-brief`.
3. The AI service runs:
   - NEWS2-inspired physiological scoring (including °F → °C conversion),
   - an ML probability from the retrained emergency model,
   - hard clinical guardrails (SpO2 < 90, systolic < 90, HR > 130 or < 40,
     pCO2 > 50, pH < 7.30, K+ > 5.5, lactate > 2.0) that always escalate acuity,
   - priority ranking of vitals with deltas vs. the previous record,
   - critical CBC/KFT/LFT/ABG/ECG flags and 2–3 factual summary bullets.
4. If the AI service is unreachable, `aiController.buildFallbackEmergencyBrief`
   produces a deterministic rule-based brief with `source: "backend-fallback"`.
5. The frontend renders the shared `EmergencyClinicalBrief` component at the top of
   the Doctor and Emergency (Break-Glass) views, with an explicit
   *“AI Clinical Decision Support — Verify against bedside assessment”* footer.

### AI document extraction
`POST /extract-record` preprocesses images with OpenCV (EXIF orientation, CLAHE,
adaptive threshold, deskew), OCRs with Tesseract, masks header PII, and extracts
vitals, SpO2, lab markers, ECG summary, and document category.

## 3. Persistence

| Driver | Enables | Behaviour |
|---|---|---|
| `json` (default) | zero-dependency local demo | single JSON document, atomic temp-file + rename writes |
| `sqlite` (`DB_DRIVER=sqlite`) | Node ≥ 22.5 | built-in `node:sqlite`; WAL mode; aggregate document stored transactionally; `auditLog` mirrored into append-only `audit_events` |

Both drivers are accessed through the same `getDb()/save()` contract, so no
controller changes were required.

**Honest limitation:** the SQLite driver is a document store with an append-only
audit table, not a fully normalized relational schema. It improves durability,
concurrency, and audit queryability, but a production system should normalize
users, records, grants, and audit events into proper tables with migrations.

## 4. Security Model

- **Authentication:** phone OTP → JWT bearer token (`authMiddleware`).
- **Authorization:** `requireRole` + ownership checks in controllers; doctor access
  is verified on-chain via `HealthRecord.hasAccess`.
- **At-rest encryption:** AES-256-CBC for record payloads; SHA-256 content hashes.
- **Sensitive endpoint protection:** per-IP rate limiting on OTP send, upload size
  limits (10 MB), MIME/type checks on extraction, security headers.
- **Input validation:** `middleware/validate.js` validates emergency trigger,
  emergency contact, and AI prediction payloads before controllers run.
- **PII:** OCR extraction masks patient-name/UHID/phone/address header lines before
  returning `rawText`.

**Honest limitations:** decryption happens server-side, so the backend can read
record contents; IPFS can silently fall back to a local hash in dev; the dev `.env`
defaults are not production secrets; and on-chain access checks assume a connected
wallet in the browser.

## 5. AI & Clinical Safety

- The emergency model is trained on a **synthetic ICU dataset** (see
  `ai/health_ai_module/predictive_analytics/train_model.py`) covering respiratory
  failure, sepsis, hepatic/renal injury, hypertensive crisis, and diabetic
  emergencies. Cross-validation and feature-importance metadata are saved alongside
  `ai/models/emergency_model.pkl`.
- The AI service combines the ML score with NEWS2 and deterministic clinical
  guardrails, and the backend has an offline rule-based fallback.
- The brief is **decision support**, not a diagnosis. Every UI surface includes the
  verification disclaimer. This is not a regulated medical device.

## 6. Testing

| Layer | Command | Coverage focus |
|---|---|---|
| AI | `cd ai && ./venv/bin/pytest -q` | extraction/OCR, PII masking, NEWS2, guardrails, `/emergency-brief`, trends |
| Backend | `cd backend && npm test` | API controllers, RBAC/security, encryption, OTP, SQLite driver, validation, emergency flow |
| Frontend | `cd frontend && CI=true npm test -- --watchAll=false` | routing, dashboards, extraction auto-fill, trends, emergency brief |
| Contracts | `cd blockchain && npx hardhat test` | `HealthRecord` access, break-glass, audit |

CI (`.github/workflows/ci.yml`) runs all four on every push/PR to `main`.

## 7. Running with Docker

```bash
export JWT_SECRET=change-me
export AES_SECRET_KEY=01234567890123456789012345678901
docker compose up --build
# frontend http://localhost:3001 · backend http://localhost:5001 · ai http://localhost:8001
```

The compose stack persists the backend database in the `carevault-data` volume.
The local Hardhat node / contract deployment remains a separate step (or point
`ETH_RPC_URL` / `HEALTH_CONTRACT_ADDRESS` at a testnet deployment).

### Testnet & real IPFS (env-driven)
- Contract: fill `blockchain/.env` from `blockchain/.env.example`, deploy with
  `npx hardhat run scripts/deploy.js --network sepolia` (or `amoy`), then set
  `HEALTH_CONTRACT_ADDRESS` in `backend/.env` and `REACT_APP_CONTRACT_ADDRESS` in
  `frontend/.env`.
- IPFS: set `PINATA_JWT` (recommended) or `IPFS_PROJECT_ID` + `IPFS_PROJECT_SECRET`
  or `IPFS_API_URL` in `backend/.env`. Without one, a local hash fallback is used.

## 8. Honest Limitations

1. Document-store persistence (JSON/SQLite) rather than a normalized relational DB.
2. Decentralization is demo-level unless a testnet + real IPFS provider are configured.
3. The "federated learning" module is scaffolding, not used in the live request path.
4. The clinical model uses synthetic data and has not been validated on real patients.
5. Emergency push notifications are simulated (SMS/notification service logs in dev).
6. Frontend test coverage is focused on critical flows, not exhaustive UI coverage.
7. Rate limiting is in-memory per process (does not coordinate across replicas).
8. There is no real-time subscription/websocket; dashboards poll on user action.

## 9. What Changes at 10× Scale

- **Database:** move to PostgreSQL with normalized tables + migrations; keep audit
  events append-only and indexed; use row-level ownership constraints.
- **Auth/session:** short-lived access tokens + refresh rotation, OTP provider
  integration, device/session revocation, and secrets from a managed vault.
- **Storage:** always pin to IPFS (with redundancy) or move encrypted blobs to S3
  with lifecycle policies; store only pointers/hashes in the DB.
- **AI service:** queue long-running OCR jobs, cache model inference, add
  observability (latency, drift, error rates), and human-in-the-loop review.
- **Realtime:** WebSocket/SSE for emergency alerts and vitals streams; push
  notifications via FCM/APNs and SMS providers.
- **Infra:** container orchestration, health checks/readiness probes, centralized
  logging/tracing, and distributed rate limiting (Redis).
- **Frontend:** split large dashboards into feature modules, add error boundaries,
  virtualized tables, and expand test coverage around emergency/clinical flows.
