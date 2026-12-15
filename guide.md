# 🚀 CareVault — Production Deployment Guide

This guide takes CareVault from your laptop to a **live, public URL**.
For local development, see [SETUP.md](./SETUP.md).

---

## 📑 Table of Contents

1. [Deployment Architecture](#1-deployment-architecture)
2. [Prerequisites & Accounts](#2-prerequisites--accounts)
3. [Pre-Deploy Fixes (✅ Applied)](#3-pre-deploy-fixes--applied)
4. [Step 1 — Deploy the Smart Contract (Polygon Amoy)](#4-step-1--deploy-the-smart-contract-polygon-amoy)
5. [Step 2 — Deploy the AI Service (Railway)](#5-step-2--deploy-the-ai-service-railway)
6. [Step 3 — Deploy the Backend (Railway)](#6-step-3--deploy-the-backend-railway)
7. [Step 4 — Deploy the Frontend (Vercel)](#7-step-4--deploy-the-frontend-vercel)
8. [Step 5 — Verify Everything Works](#8-step-5--verify-everything-works)
9. [Environment Variable Reference](#9-environment-variable-reference)
10. [Custom Domain (Optional)](#10-custom-domain-optional)
11. [Troubleshooting](#11-troubleshooting)
12. [Production-Readiness Checklist](#12-production-readiness-checklist)

---

## 1. Deployment Architecture

CareVault has **4 parts**, and each one goes to a different place:

| Component | Tech | Hosted On | Why |
|-----------|------|-----------|-----|
| **Frontend** | React (CRA) | **Vercel** | Free static hosting, global CDN, `vercel.json` already exists |
| **Backend** | Node.js / Express 5 | **Railway** | Long-running server, persistent volume for the JSON DB |
| **AI Service** | Python / FastAPI + PyTorch | **Railway** | Needs ~1 GB RAM (PyTorch); most free tiers are too small |
| **Smart Contract** | Solidity 0.8.24 | **Polygon Amoy testnet** | Free test tokens, already configured in `hardhat.config.js` |

```mermaid
flowchart LR
    U["👤 User Browser + MetaMask"] -->|HTTPS| FE["Frontend - Vercel"]
    FE -->|"REST /api"| BE["Backend - Railway"]
    BE -->|HTTPS| AI["AI Service - Railway"]
    BE -->|"ethers.js RPC"| BC["HealthRecord.sol - Polygon Amoy"]
    BE -->|"encrypted JSON"| IPFS["IPFS - Infura or Pinata"]
    BE --- VOL[("Railway Volume - carevault.json")]
    U -.->|"MetaMask wallet"| BC
```

**Deploy order matters** (each step needs a URL/address from the previous one):

```
Contract ──► AI Service ──► Backend ──► Frontend
 (address)     (URL)          (URL)
```

---

## 2. Prerequisites & Accounts

### Local tools

| Tool | Version | Check |
|------|---------|-------|
| Node.js | 18+ (you have v24 via nvm) | `node -v` |
| Python | 3.10+ recommended | `python3 --version` |
| Git | any | `git --version` |

> 💡 **nvm users:** If `node` says "command not found", run `nvm use 24` (or `source ~/.nvm/nvm.sh` first).

### Accounts to create (all have free tiers/trials)

| Service | Purpose | Link |
|---------|---------|------|
| **GitHub** | Code hosting (you already have `garv2214/CareVault`) | https://github.com |
| **Vercel** | Frontend hosting | https://vercel.com (sign in with GitHub) |
| **Railway** | Backend + AI hosting | https://railway.com (sign in with GitHub) |
| **Alchemy** | Blockchain RPC endpoint | https://www.alchemy.com |
| **MetaMask** | Wallet for deploying the contract | https://metamask.io |
| **Polygonscan** *(optional)* | Contract verification | https://polygonscan.com |
| **Infura or Pinata** *(see Fix #6)* | IPFS storage | https://infura.io / https://pinata.cloud |

> ⚠️ **Railway pricing:** Railway gives trial credits, then requires the Hobby plan. Running 2 services (backend + AI) fits the Hobby plan. Check https://railway.com/pricing for current pricing.

---

## 3. Pre-Deploy Fixes (✅ Applied)

An audit of the codebase found 6 problems that would break or weaken a live deployment. **All code fixes have been applied and verified** (36/36 backend tests pass, plus a simulated-production check). Only the two **manual security steps** below are left for you.

| # | Problem | Fix applied | Files |
|---|---------|-------------|-------|
| 1 🔴 | `blockchain/.env.save` (private key) and `backend/db/carevault.json` (user data, OTPs) were committed to Git | Untracked with `git rm --cached` (local copies kept) and added to `.gitignore` | [`.gitignore`](./.gitignore) |
| 2 🔴 | Behind Railway's proxy every user had the same IP, so after 10 OTP requests **everyone** was blocked | `app.set("trust proxy", 1)` | [`backend/index.js`](./backend/index.js) |
| 3 🔴 | JSON DB wiped on every redeploy, and a volume couldn't be mounted on `backend/db/` (it would hide `database.js`) | New `DB_PATH` env var; parent folder created automatically | [`backend/db/database.js`](./backend/db/database.js) |
| 4 🟠 | Root `railway.json` installed packages in the repo root, so the backend's packages were never installed | Moved to `backend/railway.json`, start command `npm start`, health check `/` | [`backend/railway.json`](./backend/railway.json) |
| 5 🟠 | AI service pulled ~2.5 GB CUDA PyTorch and ignored Railway's `$PORT` | CPU-only torch index, Python 3.11 pinned, `ai/railway.json`, server reads `PORT` | [`ai/requirements.txt`](./ai/requirements.txt), [`ai/.python-version`](./ai/.python-version), [`ai/railway.json`](./ai/railway.json), [`ai/ai_server.py`](./ai/ai_server.py) |
| 6 🟠 | No IPFS on Railway, so "Add Health Record" returned **HTTP 500** | Multi-provider client: **Pinata**, Infura, or a custom node, with an automatic local-hash fallback (never crashes) | [`backend/ipfsClient.js`](./backend/ipfsClient.js) |

### 🚨 Manual step A — Retire the leaked private key (required)

The key in `blockchain/.env.save` is untracked now, but it's **still in your Git history** (and on GitHub, once pushed). Treat it as **compromised**:

1. Create a **brand-new MetaMask account** for deployments (Step 1 below).
2. Never send real funds to the old address.

### 🧹 Manual step B — Scrub Git history (recommended if the repo is public)

This rewrites history and requires a force-push, so do it deliberately. See [`git filter-repo`](https://github.com/newren/git-filter-repo) or GitHub's [guide on removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository).

```bash
# Example with git-filter-repo (brew install git-filter-repo)
git filter-repo --invert-paths --path blockchain/.env.save --path backend/db/carevault.json
git push origin --force --all
```

### 📦 IPFS options (Fix #6)

Set **one** of these on the backend. The first match wins:

| Env var(s) | Provider | Notes |
|------------|----------|-------|
| `PINATA_JWT` | **Pinata** (recommended) | Free tier. Create a JWT at https://app.pinata.cloud → API Keys |
| `IPFS_PROJECT_ID` + `IPFS_PROJECT_SECRET` | Infura | Only if your Infura account has IPFS access |
| `IPFS_API_URL` | Your own IPFS (Kubo) node | e.g. `http://my-ipfs:5001` |
| *(none)* | Local hash fallback | Records get a `local-…` ID. Fine for demos, **not real IPFS** |

If a configured provider goes down, uploads automatically fall back to a local hash, and a warning appears in the logs.

### ✅ Commit & push the fixes

```bash
git add .gitignore guide.md backend/ ai/requirements.txt ai/.python-version ai/railway.json ai/ai_server.py
git status        # review before committing
git commit -m "chore: production deployment fixes"
git push origin main
```

> ✅ The frontend already builds cleanly in CI mode (`CI=true npm run build`), so Vercel won't fail on lint warnings.

---

## 4. Step 1 — Deploy the Smart Contract (Polygon Amoy)

### 1.1 Create a fresh deployer wallet

1. Open MetaMask → **Add account** → name it `CareVault Deployer`.
2. **Account details → Show private key** → copy it.
3. Add the **Polygon Amoy** network to MetaMask:

| Field | Value |
|-------|-------|
| Network name | Polygon Amoy |
| RPC URL | `https://rpc-amoy.polygon.technology` |
| Chain ID | `80002` |
| Currency symbol | `POL` |
| Block explorer | `https://amoy.polygonscan.com` |

### 1.2 Get free test tokens

Get test POL from a faucet. Paste your **new** deployer address into one of these:
- https://faucet.polygon.technology
- https://www.alchemy.com/faucets/polygon-amoy

> 💡 You need POL in this wallet **for as long as the app runs**, because the backend pays gas for every on-chain write (register patient, add record, grant access).

### 1.3 Get an RPC URL

1. Go to Alchemy → **Create new app** → Chain: **Polygon PoS**, Network: **Amoy**.
2. Copy the HTTPS URL, which looks like: `https://polygon-amoy.g.alchemy.com/v2/<YOUR_KEY>`

### 1.4 Configure & deploy

Create **`blockchain/.env`** (this stays local only and is already gitignored):

```env
PRIVATE_KEY=0xYOUR_NEW_DEPLOYER_PRIVATE_KEY
AMOY_RPC_URL=https://polygon-amoy.g.alchemy.com/v2/YOUR_ALCHEMY_KEY
POLYGONSCAN_API_KEY=YOUR_POLYGONSCAN_KEY   # optional, for verification
```

Deploy:

```bash
cd blockchain
npm install
npx hardhat compile
npx hardhat test                                   # optional sanity check
npx hardhat run scripts/deploy.js --network amoy
```

> ⚠️ **Don't use `npm run deploy`.** That script runs `node scripts/deploy.js`, which deploys to a temporary in-memory network that disappears immediately.

Expected output:

```
✅ HealthRecord deployed successfully!
📍 Contract address: 0xAbC123...
```

📝 **Save this address.** You'll use it as `HEALTH_CONTRACT_ADDRESS` (backend) and `REACT_APP_CONTRACT_ADDRESS` (frontend).

### 1.5 (Optional) Verify on Polygonscan

```bash
npx hardhat verify --network amoy 0xYOUR_CONTRACT_ADDRESS
```

Then view it at: `https://amoy.polygonscan.com/address/0xYOUR_CONTRACT_ADDRESS`

### 1.6 Sync the ABI (only if you changed the contract)

```bash
cp blockchain/artifacts/contracts/HealthRecord.sol/HealthRecord.json frontend/src/abi/HealthRecord.json
```

---

## 5. Step 2 — Deploy the AI Service (Railway)

1. Go to https://railway.com/new → **Deploy from GitHub repo** → pick `garv2214/CareVault`.
2. Railway creates a service. Click it → **Settings**:
   - **Service name:** `carevault-ai`
   - **Root Directory:** `ai`
   - **Config-as-code path** *(if Railway doesn't detect it automatically)*: `/ai/railway.json`
3. **Settings → Networking → Generate Domain**. You'll get something like:
   `https://carevault-ai-production.up.railway.app`
4. **Deploy** and watch the build logs. The first build takes a few minutes (PyTorch install).
5. Test it:

```bash
curl https://carevault-ai-production.up.railway.app/health
# → {"status":"healthy","model_trained":false}
```

> ℹ️ `model_trained: false` is expected. The service uses its built-in rule-based predictor until you train a model with `train_model.py`.

📝 **Save the AI URL** for the next step.

---

## 6. Step 3 — Deploy the Backend (Railway)

### 3.1 Create the service

1. In the **same Railway project**, click **+ New → GitHub Repo** → pick `garv2214/CareVault` again.
2. Open the new service → **Settings**:
   - **Service name:** `carevault-backend`
   - **Root Directory:** `backend`
   - **Config-as-code path** *(if needed)*: `/backend/railway.json`
   - **Replicas:** `1` (required for the JSON database)

### 3.2 Add a persistent volume

1. Right-click the backend service → **Attach Volume** (or use **+ New → Volume**).
2. **Mount path:** `/data`

### 3.3 Generate production secrets

Run this locally **twice**: once for the JWT secret, once for the AES key:

```bash
openssl rand -hex 32
```

> ⚠️ **Never change `AES_SECRET_KEY` after launch.** All encrypted health records would become unreadable.

### 3.4 Set environment variables

Open **Variables → Raw Editor** and paste in the block below (with your real values):

```env
NODE_ENV=production
DB_PATH=/data/carevault.json

JWT_SECRET=<first openssl output>
AES_SECRET_KEY=<second openssl output>

ETH_RPC_URL=https://polygon-amoy.g.alchemy.com/v2/YOUR_ALCHEMY_KEY
HEALTH_CONTRACT_ADDRESS=0xYOUR_CONTRACT_ADDRESS
DEPLOYER_PRIVATE_KEY=0xYOUR_NEW_DEPLOYER_PRIVATE_KEY

AI_SERVICE_URL=https://carevault-ai-production.up.railway.app

# IPFS — set ONE (see Section 3); if none, a local-hash fallback is used
PINATA_JWT=
# IPFS_PROJECT_ID=
# IPFS_PROJECT_SECRET=

# Show the OTP on screen for a hosted demo (no SMS provider). Remove for real users!
# OTP_DEMO_MODE=true
```

> ❌ **Do NOT set `PORT`.** Railway injects it automatically.
> ❌ **Do NOT use the sample keys from `.env.example`.** They're public.

### 3.5 Deploy & expose

1. **Settings → Networking → Generate Domain** → e.g. `https://carevault-backend-production.up.railway.app`
2. Check the **Deploy Logs**. You should see:

```
📦 Database loaded
Blockchain client initialized for contract: 0x...
Signer: 0x... Balance: 0.5 POL
🚀 CareVault Backend listening on port 8080
```

3. Test it:

```bash
curl https://carevault-backend-production.up.railway.app/
# → {"name":"CareVault Backend","status":"running","version":"2.0.0",...}
```

📝 **Save the backend URL** for the next step.

---

## 7. Step 4 — Deploy the Frontend (Vercel)

1. Go to https://vercel.com/new → **Import** `garv2214/CareVault`.
2. Configure:
   - **Root Directory:** leave as `./` (repo root). The root [`vercel.json`](./vercel.json) already handles `cd frontend && npm run build` and SPA routing.
   - **Framework Preset:** Create React App (detected automatically from `vercel.json`).
3. **Environment Variables** (Production):

| Name | Value |
|------|-------|
| `REACT_APP_API_URL` | `https://carevault-backend-production.up.railway.app/api` |
| `REACT_APP_CONTRACT_ADDRESS` | `0xYOUR_CONTRACT_ADDRESS` |

4. Click **Deploy**. You'll get something like `https://carevault.vercel.app` 🎉

> ⚠️ **`REACT_APP_*` values are baked in at build time.** If you change them later, go to **Deployments → ⋯ → Redeploy**.
> ⚠️ Don't forget the `/api` suffix on `REACT_APP_API_URL`.

---

## 8. Step 5 — Verify Everything Works

Work through this checklist on your live site:

| # | Test | How | Expected |
|---|------|-----|----------|
| 1 | Backend alive | `curl <backend-url>/` | `"status":"running"` |
| 2 | AI alive | `curl <ai-url>/health` | `"status":"healthy"` |
| 3 | Frontend loads | Open Vercel URL | Login page, no console errors |
| 4 | Deep links work | Refresh on any inner page | No 404 (SPA rewrite) |
| 5 | OTP login | Enter phone → read the code from the **Demo mode** banner (if `OTP_DEMO_MODE=true`) or **Railway → backend → Deploy Logs** | Log line `📱 OTP for <phone>: 123456` |
| 6 | Register | Complete profile setup | Redirect to dashboard |
| 7 | AI prediction | Submit vitals | Response with `source: "ml-model"` or `"rule-based"` (not `"backend-fallback"`) |
| 8 | Wallet | Click **Connect Wallet** (MetaMask on Amoy) | Address shown |
| 9 | Add record | Upload a health record | `201`; real CID if an IPFS provider is set, else `local-…`; `txHash` if the chain is configured |
| 10 | On-chain proof | Open `amoy.polygonscan.com/address/<contract>` | New transactions appear |
| 11 | Persistence | Railway → backend → **Redeploy**, then log in again | User still exists |

> 📱 **About OTP:** No SMS provider is connected yet ([`otpService.js`](./backend/services/otpService.js)).
> - **Locally** (`NODE_ENV` not `production`), **demo mode is on by default**: the OTP appears in a yellow "Demo mode" banner on the Verify screen and is filled in for you.
> - **In production** it's off. The OTP only goes to the logs, unless you set `OTP_DEMO_MODE=true` for a hosted demo.
> - Real users need an SMS provider (Twilio, MSG91, or Firebase Phone Auth). Set `OTP_DEMO_MODE=false` once that's done.

---

## 9. Environment Variable Reference

### Backend (Railway)

| Variable | Required | Example | Notes |
|----------|:---:|---------|-------|
| `NODE_ENV` | ✅ | `production` | Turns on the strict secret checks |
| `JWT_SECRET` | ✅ | 64-char hex | App crashes at boot if missing in production |
| `AES_SECRET_KEY` | ✅ | 64-char hex | App crashes at boot if missing. **Never rotate after launch** |
| `DB_PATH` | ✅ | `/data/carevault.json` | Requires Fix #3 + a volume |
| `ETH_RPC_URL` | ✅ | Alchemy Amoy URL | |
| `HEALTH_CONTRACT_ADDRESS` | ✅ | `0x…` | From Step 1 |
| `DEPLOYER_PRIVATE_KEY` | ✅ | `0x…` | Must hold test POL for gas |
| `AI_SERVICE_URL` | ✅ | `https://…railway.app` | No trailing slash |
| `IPFS_PROJECT_ID` | ⚪ | | Infura only |
| `IPFS_PROJECT_SECRET` | ⚪ | | Infura only |
| `PINATA_JWT` | ⚪ | | Pinata (recommended IPFS provider) |
| `IPFS_API_URL` | ⚪ | `http://my-ipfs:5001` | Your own IPFS node |
| `OTP_DEMO_MODE` | ⚪ | `true` / `false` | Show the OTP on screen. Default: on locally, off in production |
| `PORT` | ❌ | | Set automatically by Railway |

### AI Service (Railway)

| Variable | Required | Notes |
|----------|:---:|-------|
| `PORT` | ❌ | Set automatically by Railway, used in the start command |

### Frontend (Vercel)

| Variable | Required | Example |
|----------|:---:|---------|
| `REACT_APP_API_URL` | ✅ | `https://…railway.app/api` |
| `REACT_APP_CONTRACT_ADDRESS` | ✅ | `0x…` |

### Blockchain (local `.env` only, never deployed)

| Variable | Required | Notes |
|----------|:---:|-------|
| `PRIVATE_KEY` | ✅ | Deployer key |
| `AMOY_RPC_URL` | ✅ | Alchemy Amoy URL |
| `POLYGONSCAN_API_KEY` | ⚪ | For `hardhat verify` |
| `SEPOLIA_RPC_URL` / `ETHERSCAN_API_KEY` | ⚪ | If you deploy to Sepolia instead |

---

## 10. Custom Domain (Optional)

| Service | Where | DNS Record |
|---------|-------|------------|
| Frontend | Vercel → Project → **Settings → Domains** → add `carevault.yourdomain.com` | `CNAME` → value Vercel shows you |
| Backend | Railway → backend → **Settings → Networking → Custom Domain** → `api.yourdomain.com` | `CNAME` → value Railway shows you |

After adding the custom API domain, update `REACT_APP_API_URL` in Vercel and **redeploy**. Both platforms issue HTTPS certificates automatically.

---

## 11. Troubleshooting

| Symptom | Likely Cause | Fix |
|---------|--------------|-----|
| Backend crashes: `Cannot find module 'express'` | Root Directory not set to `backend` | Fix #4 + set Root Directory |
| Backend crashes: `JWT_SECRET environment variable must be set` | Missing env var | Add `JWT_SECRET` |
| Backend crashes: `AES_SECRET_KEY ... is required` | Missing env var | Add `AES_SECRET_KEY` |
| Log: `⚠️ Blockchain init failed` | Wrong RPC URL, contract address, or key | Recheck the 3 blockchain vars. The backend still runs, but on-chain writes are skipped |
| Log: `insufficient funds for gas` | Deployer wallet is empty | Top up from the Amoy faucet |
| Records get `local-…` IDs instead of real CIDs | No IPFS provider set, or the provider is failing | Set `PINATA_JWT` (see Section 3) and check the logs for `IPFS upload ... failed` |
| `429 Too many requests` for everyone | Missing `trust proxy` | Fix #2 |
| Users/data vanish after redeploy | No volume or `DB_PATH` not set | Fix #3 + volume at `/data` |
| Frontend calls `localhost:5000` | `REACT_APP_API_URL` not set at build time | Set it in Vercel → **Redeploy** |
| Frontend 404 on `/api/...` | Missing `/api` suffix | Use `https://…/api` |
| CORS error in browser | Backend down (error page has no CORS headers) | Check Railway logs first |
| AI build fails / out of memory | CUDA torch or not enough RAM | Fix #5a, make sure the service has ≥1 GB RAM |
| AI predictions show `source: "backend-fallback"` | Backend can't reach the AI service | Check `AI_SERVICE_URL` (https, no trailing slash) |
| MetaMask shows the wrong network | User isn't on Amoy | Switch to Polygon Amoy (chain ID 80002) |
| Can't receive OTP | No SMS provider | Locally the code appears on screen automatically. When hosted, set `OTP_DEMO_MODE=true` or read it from Railway logs |
| Port 5000 already in use (macOS) | AirPlay Receiver uses port 5000 | Use `PORT=5001` in `backend/.env` and `REACT_APP_API_URL=http://localhost:5001/api` in `frontend/.env` |

**Useful commands:**

```bash
# Railway CLI (optional)
npm i -g @railway/cli
railway login
railway link          # pick your project
railway logs          # stream logs
railway variables     # list env vars
```

---

## 12. Production-Readiness Checklist

The steps above give you a **working live demo on testnet**. Before real patients use it, work through this list:

### 🔐 Security
- [ ] Fix #1 done: secrets removed from Git, old key retired
- [ ] Fresh `JWT_SECRET` / `AES_SECRET_KEY` (not the `.env.example` values)
- [ ] Restrict CORS to your frontend domain:
      `app.use(cors({ origin: ["https://carevault.vercel.app"] }))` in `backend/index.js` and `allow_origins` in `ai/ai_server.py`
- [ ] Store the deployer key in a secrets manager or KMS, not just as a plain env var
- [ ] Enable GitHub secret scanning / Dependabot on the repo

### 📱 Features that are mocked today
- [ ] **OTP SMS:** integrate Twilio / MSG91 / Firebase in `backend/services/otpService.js`
- [ ] **Emergency SMS & push:** `notificationService.js` only logs to the console (`mock-sms`, `mock-push`)
- [ ] **IPFS:** real pinning provider (Fix #6)

### 🗄️ Data & Scale
- [ ] Migrate the JSON file DB → PostgreSQL / MongoDB (Railway provides both as one-click add-ons)
- [ ] Set up volume backups (Railway → Volume → Backups)
- [ ] Move the in-memory rate limiter to Redis if you run more than one instance

### ⛓️ Blockchain
- [ ] Monitor the deployer wallet balance (set an alert)
- [ ] Mainnet (Polygon PoS) only after a smart-contract security audit

### ⚖️ Compliance
- [ ] Health data is regulated. Review **India's DPDP Act 2023** (and HIPAA/GDPR if you serve those regions) before storing real patient data

---

## 🔁 Updating After Launch

All three platforms **auto-deploy on every push to `main`**:

```bash
git add -A
git commit -m "feat: something new"
git push origin main
# → Vercel rebuilds the frontend, Railway rebuilds the backend + AI
```

> 💡 To limit rebuilds, set **Watch Paths** in each Railway service (e.g. `backend/**` and `ai/**`) so a frontend-only change doesn't redeploy the backend.

---

**Deployment Summary Card** (fill this in as you go):

```
Contract address : 0x________________________________
Explorer         : https://amoy.polygonscan.com/address/0x____________
AI service URL   : https://______________________.up.railway.app
Backend URL      : https://______________________.up.railway.app
Frontend URL     : https://______________________.vercel.app
```
