// backend/ipfsClient.js
//
// Multi-provider IPFS client. Provider is chosen from env vars (first match wins):
//   1. PINATA_JWT                              -> Pinata (REST API, recommended for production)
//   2. IPFS_PROJECT_ID + IPFS_PROJECT_SECRET   -> Infura IPFS
//   3. IPFS_API_URL                            -> Any IPFS HTTP API (e.g. your own Kubo node)
//   4. (dev only) local node at 127.0.0.1:5001
//   5. Local SHA-256 fallback ("local-<hash>") -> never real IPFS, but uploads won't crash
//
// If a configured provider fails at upload time, we log a warning and fall back to (5)
// so that adding a health record never returns HTTP 500 because of IPFS.
const axios = require("axios");
const crypto = require("crypto");
require("dotenv").config();

const PINATA_ENDPOINT = "https://api.pinata.cloud/pinning/pinJSONToIPFS";

let client = null;
let mode = null; // "pinata" | "infura" | "custom" | "local-node" | "local-fallback"
let ipfsModule = null;

function localFallbackClient() {
  return {
    add: async (data) => {
      const hash = crypto.createHash("sha256").update(typeof data === "string" ? data : JSON.stringify(data)).digest("hex");
      return { path: `local-${hash.slice(0, 16)}` };
    },
  };
}

function pinataClient(jwt) {
  return {
    add: async (data) => {
      let content;
      if (Buffer.isBuffer(data)) {
        content = { encoding: "base64", data: data.toString("base64") };
      } else if (typeof data === "string") {
        try { content = JSON.parse(data); } catch { content = { data }; }
      } else {
        content = data;
      }
      const res = await axios.post(
        PINATA_ENDPOINT,
        { pinataContent: content, pinataMetadata: { name: `carevault-${Date.now()}` } },
        { headers: { Authorization: `Bearer ${jwt}` }, timeout: 15000 }
      );
      return { path: res.data.IpfsHash };
    },
  };
}

// Lazy load ipfs-http-client using dynamic import (it's an ESM-only package)
async function loadIPFS() {
  if (ipfsModule) return ipfsModule;
  try {
    ipfsModule = await import("ipfs-http-client");
    return ipfsModule;
  } catch (error) {
    console.warn("⚠️ Failed to load ipfs-http-client:", error.message);
    return null;
  }
}

function useFallback(reason) {
  if (reason && process.env.NODE_ENV !== "test") {
    console.warn(`⚠️ IPFS: ${reason} — using local hash fallback (records are NOT pinned to IPFS)`);
  }
  client = localFallbackClient();
  mode = "local-fallback";
  return client;
}

async function init() {
  if (client) return client;

  const pinataJwt = process.env.PINATA_JWT || "";
  const projectId = process.env.IPFS_PROJECT_ID || "";
  const projectSecret = process.env.IPFS_PROJECT_SECRET || "";
  const customUrl = process.env.IPFS_API_URL || "";
  const isProd = process.env.NODE_ENV === "production";

  // 1. Pinata (no extra dependency needed)
  if (pinataJwt) {
    client = pinataClient(pinataJwt);
    mode = "pinata";
    console.log("📦 IPFS client initialized (Pinata)");
    return client;
  }

  // 2-4 need ipfs-http-client
  if (!projectId && !customUrl && isProd) {
    return useFallback("no IPFS provider configured (set PINATA_JWT, IPFS_PROJECT_ID/SECRET, or IPFS_API_URL)");
  }

  const ipfs = await loadIPFS();
  if (!ipfs) return useFallback("ipfs-http-client unavailable");

  try {
    const { create } = ipfs;
    if (projectId && projectSecret) {
      const auth = "Basic " + Buffer.from(projectId + ":" + projectSecret).toString("base64");
      client = create({ host: "ipfs.infura.io", port: 5001, protocol: "https", headers: { authorization: auth } });
      mode = "infura";
      console.log("📦 IPFS client initialized (Infura)");
    } else if (customUrl) {
      client = create({ url: customUrl });
      mode = "custom";
      console.log(`📦 IPFS client initialized (${customUrl})`);
    } else {
      client = create({ url: "http://127.0.0.1:5001" });
      mode = "local-node";
      console.log("📦 IPFS client initialized (local node)");
    }
  } catch (error) {
    return useFallback(`client initialization failed: ${error.message}`);
  }

  return client;
}

/**
 * upload JSON or Buffer. Returns ipfs path (CID), or a "local-<hash>" id if IPFS is unavailable.
 * @param {Buffer|string|object} data
 */
async function uploadJSON(data) {
  if (!client) await init();
  const payload = typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data);
  try {
    const result = await client.add(payload);
    return result.path || result.cid?.toString() || result; // CID
  } catch (error) {
    if (process.env.NODE_ENV !== "test") {
      console.warn(`⚠️ IPFS upload via ${mode} failed (${error.message}) — using local hash fallback`);
    }
    const fallback = await localFallbackClient().add(payload);
    return fallback.path;
  }
}

function getMode() {
  return mode;
}

/**
 * Explicitly retrieve JSON content by IPFS CID via configured gateway(s).
 * Returns null for local fallback CIDs ("local-...") so callers can fall back cleanly.
 * @param {string} cid
 * @param {{ timeout?: number }} [options]
 */
async function fetchJSON(cid, options = {}) {
  const cleanCid = String(cid || "").trim();
  if (!cleanCid || cleanCid.startsWith("local-")) {
    return null;
  }
  const timeout = options.timeout || 3000;
  const customGateway = process.env.IPFS_GATEWAY_URL || "";
  const gateways = [];
  if (customGateway) {
    gateways.push(`${customGateway.replace(/\/$/, "")}/${cleanCid}`);
  }
  if (process.env.PINATA_JWT) {
    gateways.push(`https://gateway.pinata.cloud/ipfs/${cleanCid}`);
  }
  gateways.push(`https://ipfs.io/ipfs/${cleanCid}`);

  let lastError = null;
  for (const url of gateways) {
    try {
      const resp = await axios.get(url, { timeout });
      if (resp && resp.data) return resp.data;
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError) {
    throw lastError;
  }
  return null;
}

module.exports = { init, uploadJSON, fetchJSON, getMode };
