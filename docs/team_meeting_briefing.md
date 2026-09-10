# 🎤 Team Meeting Briefing: CareVault + The Break-Glass Research Paper

> **Purpose:** Onboard new team members (zero project knowledge) and introduce our
> final-year research paper direction.
> **Total time:** ~30–35 minutes (Part 1: 10–15 min, Part 2: 15–20 min)

---

# PART 1 — The Project (10–15 min)

## 1.1 Open with a Story (hook them)

> *"A man collapses on the road. He's rushed to a hospital he's never visited. He's
> unconscious. The doctors need to know: Is he diabetic? Is he allergic to penicillin?
> Does he have a heart condition? They have NOTHING. His records sit in another
> hospital's locked server. This gap kills people every day."*

That's the problem CareVault solves.

## 1.2 The Three Failures of Current Health Records

| # | Failure | Everyday Example |
|---|---|---|
| 1 | **Locked during emergencies** | ER can't see your history when you can't speak |
| 2 | **Tamperable & breachable** | One hacked server exposes millions of records; insiders can silently edit files |
| 3 | **Dumb data** | Hospitals collect vitals but no system *warns* before a patient crashes |

## 1.3 The One-Line Definition

> **CareVault = a patient-owned health record vault where blockchain guarantees
> records can't be faked, IPFS guarantees they can't be lost, and AI guarantees
> they get *used* to save lives.**

## 1.4 The Four Layers (draw this on a whiteboard)

```
┌─────────────────────────────────────────────┐
│  4. AI LAYER                                │
│  EmergencyPredictor • RiskModel • TabPFN    │
│  "Is this patient about to crash?"          │
├─────────────────────────────────────────────┤
│  3. BLOCKCHAIN LAYER (Solidity)             │
│  Record hashes • Ownership • Access logs    │
│  "Nobody can cheat the system"              │
├─────────────────────────────────────────────┤
│  2. STORAGE LAYER (IPFS)                    │
│  Actual medical files, distributed          │
│  "No single server to hack"                 │
├─────────────────────────────────────────────┤
│  1. APP LAYER (React + Node.js)             │
│  Login (OTP + signed tokens) • Upload •     │
│  EmergencyButton                            │
└─────────────────────────────────────────────┘
```

## 1.5 Walk Through One Record's Journey

1. Patient logs in → **OTP verifies** identity → app issues a **signed token**
   (like a tamper-proof wristband)
2. Patient uploads a medical report → system computes its **SHA-256 fingerprint**
3. File goes to **IPFS** → returns a content address
4. The fingerprint + IPFS address are written to the **blockchain** via our smart contract
5. Now: *any* change to the file changes its fingerprint → mismatch with the chain →
   **tampering is mathematically exposed**

## 1.6 The Star Feature — Emergency Access (transition to paper)

> *"And here's the part nobody else solves well: what happens in an emergency?
> That's our research paper."*

---

# PART 2 — The Research Paper (15–20 min)

## 2.1 The Term: "Break-Glass"

Borrowed from fire-alarm boxes — *break the glass to get the emergency key*.
In healthcare IT, **break-glass access** = emergency override that grants record
access **bypassing normal consent**, but with **strict logging and accountability**.

## 2.2 The Core Dilemma (this IS the research problem)

```
        PRIVACY  ←─────────────→  URGENCY
     "lock everything down"    "open everything up"
```

- **Too locked** → patient dies while paperwork happens
- **Too open** → privacy violated, records abused, no accountability

**Every existing system picks a side. Our paper's contribution: a protocol that gets both.**

## 2.3 The Research Gap (why this is publishable)

Most blockchain-EHR papers (MedRec-style) stop at *"records stored on chain,
patient grants access."* They **assume consent is always possible**. But consent
requires a *conscious, reachable patient*. **The emergency scenario is a blind
spot in the literature** — and our smart contract already implements a working answer.

## 2.4 Our Protocol — How It Works

**Phase 1 — Peace time (patient in control):**
- Patient registers on-chain → becomes sole **owner** of their record vault
- Patient **pre-authorizes** specific emergency responders
  (doctor/hospital/paramedic wallet addresses)
- Patient can **revoke** anyone at any time

**Phase 2 — The emergency:**
1. Responder triggers **break-glass access** (one tap on the EmergencyButton)
2. Smart contract checks: *Is this responder pre-authorized?*
3. ✅ Yes → access granted **instantly**, no patient action needed
4. 📝 An **event is emitted on-chain** — the access is now permanently,
   publicly, tamper-proofly logged
5. Responder retrieves the IPFS hash → fetches the record → **verifies the
   SHA-256 fingerprint against the chain** (proves the record wasn't altered)

**Phase 3 — Aftermath (accountability):**
- Every break-glass event is permanently auditable — *who, when, which record*
- Abuse is deterred because it's on a public ledger
- Patient (or family) can review exactly who accessed what

## 2.5 The AI Twist (our differentiator)

Our paper doesn't stop at access — we **fuse AI risk stratification into the protocol**:
- The **EmergencyPredictor** scores live vitals (HR, BP, SpO₂, temperature, consciousness)
- High risk score → system can **prioritize/justify** the emergency access request
- This gives us a *risk-driven* break-glass, not just an *identity-driven* one —
  **no existing paper combines these**

## 2.6 Research Questions (write these on the slide)

| RQ | Question | How We Answer It |
|---|---|---|
| RQ1 | Is pre-authorized on-chain emergency access **faster** than consent-based flows? | Latency benchmarks (local chain vs. testnet) |
| RQ2 | What does it **cost**? | Gas measurement per contract function |
| RQ3 | Is the audit trail **stronger** than centralized logs? | Threat-model comparison table |
| RQ4 | Does **AI risk scoring** improve emergency triage? | Accuracy/precision/recall on our dataset |

## 2.7 Experiments We'll Run

1. **Latency test** — time from break-glass request → record in hand
   (Hardhat local network + a public testnet like Sepolia)
2. **Gas cost table** — register, authorize, deauthorize, add record, break-glass access
3. **Tamper detection demo** — modify a record, show fingerprint mismatch
4. **AI evaluation** — train on our generated dataset, report
   accuracy/precision/recall/F1, compare with the rule-based fallback
5. **Comparison matrix** — CareVault vs. MedRec-style systems vs. plain centralized EHR

## 2.8 Proposed Title & Structure

**Title:**
> *"A Blockchain-Based Health Record System with Pre-Authorized Emergency
> Break-Glass Access and AI-Driven Risk Stratification"*

**Structure:** Introduction → Related Work → Architecture →
**Emergency Access Protocol (core contribution)** → Implementation → Results → Conclusion

## 2.9 Suggested Team Split

| Member | Ownership |
|---|---|
| A | Smart contract + gas/latency experiments |
| B | Backend + IPFS integration + auth flow |
| C | AI models + dataset + evaluation metrics |
| D | Frontend (EmergencyButton UX) + paper writing/diagrams |

---

# 🛡️ Anticipated Questions (be ready!)

**Q: "What is CareVault?" (the 5-point answer)**
> 1. **Patient-Owned Digital Health Vault** — a decentralized platform where patients
>    store and control all their medical records in one place, instead of records being
>    scattered across hospitals.
> 2. **Blockchain-Secured Integrity** — every record's SHA-256 fingerprint is anchored
>    on-chain via a Solidity smart contract, so any tampering is instantly detectable.
> 3. **Decentralized Storage (IPFS)** — actual medical files live on distributed IPFS
>    storage, eliminating single points of failure and keeping sensitive data off-chain.
> 4. **Emergency "Break-Glass" Access** — patients pre-authorize responders who get
>    instant, fully-logged access to records during emergencies, when the patient
>    can't consent.
> 5. **AI-Driven Early Warning** — an AI layer (EmergencyPredictor, RiskModel) analyzes
>    vitals to predict emergencies before they happen — reactive to predictive care.

**Q: "What if the patient never pre-authorized anyone?"**
> Honest answer: current design requires pre-authorization. Future work =
> hospital-consortium fallback (e.g., 2-of-3 guardian approval). We state this
> as a limitation + future scope — reviewers respect that.

**Q: "Why blockchain and not just a database with logs?"**
> A database's admin can edit logs. On-chain events are immutable and publicly
> verifiable — trust without a trusted party.

**Q: "Isn't putting health data on-chain a privacy disaster?"**
> No — **only hashes go on-chain**. Actual records live on IPFS (encrypted),
> and the hash is just a fingerprint.

**Q: "What if the AI gives a wrong prediction?"**
> AI only *assists triage*; access control is still identity-based on-chain.
> AI failure degrades gracefully to the rule-based fallback.

---

## 🎯 Closing line for the meeting

> *"The project is our vehicle; the break-glass protocol is our research
> contribution. Nobody in the literature has combined pre-authorized on-chain
> emergency access with AI risk stratification — that's the gap we fill."*
