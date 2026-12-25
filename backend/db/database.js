const fs = require("fs");
const os = require("os");
const path = require("path");

// Persistence is pluggable via DB_DRIVER:
//   json   (default) — atomic temp+rename JSON document; zero dependencies.
//   sqlite (opt-in)  — Node's built-in node:sqlite (Node >= 22.5). Stores the
//                      aggregate document transactionally (WAL) and mirrors the
//                      audit log into an append-only `audit_events` table.
// In production, point DB_PATH at a persistent volume (e.g. /data/carevault.json
// or /data/carevault.sqlite), otherwise data is lost on every redeploy.
// Under Jest (NODE_ENV=test) we NEVER touch the real dev database: resetDb() in the
// test suites would otherwise wipe every user and record in backend/db/carevault.json.
const DB_DRIVER = String(process.env.DB_DRIVER || "json").toLowerCase();
const TEST_MODE = process.env.NODE_ENV === "test";
const DB_PATH = process.env.DB_PATH || (
  DB_DRIVER === "sqlite"
    ? (TEST_MODE
      ? path.join(os.tmpdir(), `carevault-test-${process.pid}.sqlite`)
      : path.join(__dirname, "carevault.sqlite"))
    : (TEST_MODE
      ? path.join(os.tmpdir(), `carevault-test-${process.pid}.json`)
      : path.join(__dirname, "carevault.json"))
);

let store = null;
let activeDriver = DB_DRIVER;

function getStore() {
  if (store) return store;
  if (DB_DRIVER !== "sqlite") return null;
  try {
    const { createSqliteStore } = require("./sqliteStore");
    store = createSqliteStore(DB_PATH);
    activeDriver = "sqlite";
    return store;
  } catch (err) {
    console.warn(`⚠️ SQLite driver unavailable (${err.message}); falling back to JSON persistence`);
    activeDriver = "json";
    return null;
  }
}

function readJsonStore() {
  if (!fs.existsSync(DB_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
  } catch (e) {
    // Never silently overwrite a corrupt DB with an empty one — keep a copy first.
    const corruptCopy = `${DB_PATH}.corrupt-${Date.now()}`;
    fs.copyFileSync(DB_PATH, corruptCopy);
    console.error(`❌ Could not parse ${DB_PATH} (${e.message}). Copied to ${corruptCopy}; starting fresh.`);
    return null;
  }
}

function writeJsonStore(payload) {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  try {
    const tempPath = `${DB_PATH}.tmp.${Date.now()}`;
    fs.writeFileSync(tempPath, payload);
    fs.renameSync(tempPath, DB_PATH);
  } catch (err) {
    // Fallback direct write
    fs.writeFileSync(DB_PATH, payload);
  }
}

const DEFAULT_DATA = {
  users: [],
  doctors: [],
  hospitals: [],
  specialties: [
    { id: "cardiology", name: "Cardiology" },
    { id: "neurology", name: "Neurology" },
    { id: "orthopedics", name: "Orthopedics" },
    { id: "pediatrics", name: "Pediatrics" },
    { id: "dermatology", name: "Dermatology" },
    { id: "general", name: "General Medicine" },
  ],
  appointments: [],
  timeSlots: [],
  healthRecords: [],
  medications: [],
  articles: [
    {
      id: "art1",
      title: "Understanding Blood Pressure",
      summary: "Learn what systolic and diastolic numbers mean for your health.",
      category: "Heart Health",
      content: "Blood pressure measures the force of blood against artery walls...",
    },
    {
      id: "art2",
      title: "Diabetes Management Tips",
      summary: "Daily habits that help manage blood sugar levels effectively.",
      category: "Diabetes",
      content: "Regular monitoring, balanced diet, and exercise are key...",
    },
    {
      id: "art3",
      title: "Emergency Preparedness",
      summary: "How to prepare your medical info for emergencies.",
      category: "Emergency",
      content: "Keep emergency contacts updated and carry your patient ID...",
    },
  ],
  emergencyContacts: [],
  notifications: [],
  auditLog: [],
  accessGrants: [],       // local mirror of on-chain grants (for UI listing)
  emergencyRequests: [],  // break-glass requests awaiting / completed MFA
  emergencySessions: [],  // active/expired 2-hour break-glass emergency grants (synced mirror)
  emergencyResponders: [], // synced mirror of on-chain authorizeEmergency(patientId, wallet)
  emergencyTokens: {},    // synced mirror of on-chain setEmergencyToken(patientId, hashedToken)
  doseLogs: [],           // medication adherence log
  vitalsReadings: [],     // IoT / wearable telemetry
  otpStore: {},
  verifiedPhones: {},
  sessions: {},
};

let data = null;

const SEEDED_DOCTOR_NAMES = [
  "Dr. Ananya Sharma",
  "Dr. Rohan Patel",
  "Dr. Vikram Kumar",
  "Dr. Meera Singh",
  "Dr. Arjun Reddy",
  "Dr. Priya Nair",
  "Dr. Siddharth Mehta",
  "Dr. Kavita Joshi",
  "Dr. Rajesh Iyer",
  "Dr. Sneha Kulkarni",
  "Dr. Aditya Verma",
  "Dr. Divya Menon",
];

function upgradePlaceholderDoctorNames() {
  if (!data || !Array.isArray(data.doctors)) return 0;
  let updated = 0;
  const placeholderRe = /^Dr\. [A-Za-z]+ [A-Z]\.$/;
  for (const doc of data.doctors) {
    const match = /^doc-(\d{3})$/.exec(doc.id);
    if (match && placeholderRe.test(doc.name)) {
      const idx = parseInt(match[1], 10) - 1;
      if (idx >= 0 && idx < SEEDED_DOCTOR_NAMES.length) {
        doc.name = SEEDED_DOCTOR_NAMES[idx];
        updated++;
      }
    }
  }
  if (updated > 0) save();
  return updated;
}

function load() {
  const sqlite = getStore();
  const parsed = sqlite ? sqlite.read() : readJsonStore();
  if (parsed) {
    data = { ...JSON.parse(JSON.stringify(DEFAULT_DATA)), ...parsed };
    upgradePlaceholderDoctorNames();
    replenishSlots();
    return data;
  }
  data = JSON.parse(JSON.stringify(DEFAULT_DATA));
  seedDoctors();
  save();
  return data;
}

function save() {
  if (!data) return;
  const sqlite = getStore();
  if (sqlite) {
    sqlite.write(data);
    return;
  }
  writeJsonStore(JSON.stringify(data, null, 2));
}

function resetDb() {
  data = JSON.parse(JSON.stringify(DEFAULT_DATA));
  seedDoctors();
  save();
  return data;
}

function seedDoctors() {
  const cities = ["Mumbai", "Delhi", "Bangalore", "Chennai", "Hyderabad"];
  const specs = data.specialties;
  data.doctors = [];
  data.hospitals = [
    { id: "hosp1", name: "Apollo Hospital", city: "Mumbai", address: "Plot 13, Mumbai" },
    { id: "hosp2", name: "Fortis Healthcare", city: "Delhi", address: "Sector 62, Noida" },
    { id: "hosp3", name: "Manipal Hospital", city: "Bangalore", address: "HAL Airport Road" },
    { id: "hosp4", name: "MIOT International", city: "Chennai", address: "Chennai Bypass" },
    { id: "hosp5", name: "Yashoda Hospital", city: "Hyderabad", address: "Malakpet" },
  ];
  for (let i = 1; i <= 12; i++) {
    const spec = specs[i % specs.length];
    const city = cities[i % cities.length];
    const doctorId = `doc-${String(i).padStart(3, "0")}`;
    data.doctors.push({
      id: doctorId,
      name: SEEDED_DOCTOR_NAMES[i - 1] || `Dr. Specialist ${i}`,
      specialty: spec.id,
      specialtyName: spec.name,
      city,
      hospitalId: data.hospitals[i % data.hospitals.length].id,
      rating: (4 + Math.random()).toFixed(1),
      experience: 5 + (i % 20),
      bio: `Experienced ${spec.name} specialist in ${city}.`,
      walletAddress: "",
    });
    // Generate time slots for next 7 days
    for (let d = 0; d < 7; d++) {
      const date = new Date();
      date.setDate(date.getDate() + d);
      const dateStr = date.toISOString().split("T")[0];
      const times = ["09:00", "10:00", "11:00", "14:00", "15:00", "16:00"];
      for (const time of times) {
        data.timeSlots.push({
          id: `slot-${doctorId}-${dateStr}-${time}`,
          doctorId,
          date: dateStr,
          time,
          available: true,
          bookedBy: null,
        });
      }
    }
  }
}

const DEFAULT_SLOT_TIMES = ["09:00", "10:00", "11:00", "14:00", "15:00", "16:00"];

/**
 * Seeded slots used to be generated once (for 7 days from DB creation), so after a
 * week no doctor was bookable. Top up every directory doctor to 7 days ahead.
 * Returns the number of slots created.
 */
function replenishSlots(days = 7) {
  if (!data) return 0;
  let created = 0;
  const existing = new Set(data.timeSlots.map((s) => s.id));
  for (const doctor of data.doctors) {
    for (let d = 0; d < days; d++) {
      const date = new Date();
      date.setDate(date.getDate() + d);
      const dateStr = date.toISOString().split("T")[0];
      for (const time of DEFAULT_SLOT_TIMES) {
        const id = `slot-${doctor.id}-${dateStr}-${time}`;
        if (existing.has(id)) continue;
        data.timeSlots.push({ id, doctorId: doctor.id, date: dateStr, time, available: true, bookedBy: null });
        existing.add(id);
        created++;
      }
    }
  }
  if (created > 0) save();
  return created;
}

function getDb() {
  if (!data) load();
  return data;
}

function generateId(prefix) {
  return `${prefix}-${Date.now()}-${require("crypto").randomBytes(4).toString("hex")}`;
}

module.exports = {
  load,
  save,
  resetDb,
  getDb,
  generateId,
  replenishSlots,
  DB_PATH,
  getDriver: () => activeDriver,
  getStore: () => getStore(),
};
