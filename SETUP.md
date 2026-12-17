# CareVault - Integrated Application Setup

## Architecture

```
Frontend (React) ──► Backend (Node.js/Express) ──► AI Service (Python/FastAPI)
       │                      │                           │
       └── ethers.js ──► Blockchain (Solidity)     Federated Learning
                              │
                           IPFS (encrypted records)
```

## Quick Start (4 terminals)

### Terminal 1: Blockchain
```bash
cd blockchain && npm install && npx hardhat compile
npx hardhat node
```

### Terminal 2: Deploy Contract
```bash
cd blockchain && npx hardhat run scripts/deploy.js --network localhost
# Copy contract address to backend/.env and frontend/.env
```

### Terminal 3: AI Service
```bash
cd ai && pip install -r requirements.txt
python3 ai_server.py
# Runs on http://localhost:8001
```

### Terminal 4: Backend
```bash
cd backend && npm install
# Create backend/.env (see below)
node index.js
# Runs on http://localhost:5001 (5001 avoids macOS AirPlay collision on 5000)
```

### Terminal 5: Frontend
```bash
cd frontend && npm install && npm start
# Runs on http://localhost:3001
```

## Environment Variables

### backend/.env
```
PORT=5001
ETH_RPC_URL=http://127.0.0.1:8545
HEALTH_CONTRACT_ADDRESS=<from deploy output>
DEPLOYER_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
AES_SECRET_KEY=01234567890123456789012345678901
AI_SERVICE_URL=http://localhost:8001
JWT_SECRET=carevault-dev-secret
# Optional: DB_DRIVER=json (default) | sqlite (Node >= 22.5)
# Optional IPFS: PINATA_JWT=... (or IPFS_PROJECT_ID + IPFS_PROJECT_SECRET, or IPFS_API_URL)
```

### frontend/.env
```
PORT=3001
REACT_APP_API_URL=http://localhost:5001/api
REACT_APP_CONTRACT_ADDRESS=<from deploy output>
```

> Optional: set `DB_DRIVER=sqlite` in `backend/.env` (Node ≥ 22.5) to persist the
> aggregate document transactionally with WAL + an append-only `audit_events` table.

## Docker Compose

```bash
export JWT_SECRET=change-me
export AES_SECRET_KEY=01234567890123456789012345678901
docker compose up --build
# frontend http://localhost:3001 · backend http://localhost:5001 · ai http://localhost:8001
```

## Tests

```bash
cd ai && ./venv/bin/pytest -q                                  # AI service
cd backend && npm test                                         # Backend (Jest)
cd frontend && CI=true npm test -- --watchAll=false            # Frontend
cd frontend && npm run build                                   # Production build
cd blockchain && npx hardhat test                              # Smart contracts
```

CI runs all of the above on push/PR via `.github/workflows/ci.yml`.
See `docs/ARCHITECTURE.md` for design trade-offs, limitations, and the 10× scaling plan.

## API Modules

| Module | Base Path | Features |
|--------|-----------|----------|
| Auth | `/api/auth` | OTP send/verify, register, profile |
| Health | `/api/health` | Records, emergency, contacts, audit |
| Providers | `/api/providers` | Doctors, hospitals, slots, search |
| Appointments | `/api/appointments` | Book, cancel, schedule (atomic) |
| Content | `/api/content` | Medications, articles, notifications |
| AI | `/api/ai` | Predictions, classification, federated status |

## User Roles

- **Patient**: Records, appointments, medications, emergency SOS
- **Doctor**: Patient access, schedule, time slot management
- **Admin**: Directory management, hospitals, doctors

## OTP Login (Dev Mode)

OTP is logged to the backend console. Use the displayed code in the verification screen.
