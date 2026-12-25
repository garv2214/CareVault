const { ethers } = require("ethers");
require("dotenv").config();

const RPC_URL = process.env.ETH_RPC_URL || "http://127.0.0.1:8545";
const PRIVATE_KEY = process.env.DEPLOYER_PRIVATE_KEY || "";
const CONTRACT_ADDRESS = process.env.HEALTH_CONTRACT_ADDRESS || "";

const CONTRACT_ABI = [
  "function admin() external view returns (address)",
  "function EMERGENCY_WINDOW() external view returns (uint256)",
  "function registerPatient(string _patientId) external",
  "function addRecord(string _patientId, string _ipfsHash, string _contentHash) external",
  "function grantAccess(string _patientId, address _grantee, uint256 _expiresAt) external",
  "function revokeAccess(string _patientId, address _grantee) external",
  "function authorizeEmergency(string _patientId, address _responder) external",
  "function deauthorizeEmergency(string _patientId, address _responder) external",
  "function emergencyAccess(string _patientId, string _reason) external",
  "function breakGlassAccess(string _patientId, string _hashedToken, string _reason) external",
  "function patientEmergencySOS(string _patientId, string _reason) external",
  "function setEmergencyToken(string _patientId, string _hashedToken) external",
  "function hasAccess(string _patientId, address _addr) external view returns (bool)",
  "function isEmergencyAuthorized(string _patientId, address _addr) external view returns (bool)",
  "function hasActiveEmergencyGrant(string _patientId, address _accessor) external view returns (bool)",
  "function getEmergencyGrant(string _patientId, address _accessor) external view returns (bool, uint256, uint256, string, string)",
  "function hasEmergencyToken(string _patientId) external view returns (bool)",
  "function getRecordCount() external view returns (uint256)",
  "function getRecordById(uint256) external view returns (uint256, string, string, string, uint256, address)",
  "function getRecordIdsForPatient(string) external view returns (uint256[])",
  "function getAuditLogCount() external view returns (uint256)",
  "function getAuditEntry(uint256) external view returns (uint256, string, address, string, string, uint256)",
  "function getPatientOwner(string) external view returns (address)",
  "function patientOwners(string) external view returns (address)",
  "event RecordAdded(uint256 indexed id, string patientId, string ipfsHash, string contentHash, address indexed uploader)",
  "event AccessGranted(string indexed patientId, address indexed grantee, uint256 expiresAt)",
  "event EmergencyAccessed(string indexed patientId, address indexed accessor, string reason, uint256 timestamp, uint256 expiresAt)",
  "event BreakGlassAccess(string indexed patientId, address indexed accessor, string reason, uint256 timestamp, uint256 expiresAt)",
];

let provider, signer, contract;

async function init() {
  provider = new ethers.JsonRpcProvider(RPC_URL, undefined, { staticNetwork: true });

  const accounts = await provider.send("eth_accounts", []).catch(() => []);

  if (PRIVATE_KEY && PRIVATE_KEY.length > 0) {
    const wallet = new ethers.Wallet(PRIVATE_KEY, provider);
    signer = wallet;
  } else if (process.env.NODE_ENV !== "production" && accounts.length > 0) {
    console.warn("⚠️ No DEPLOYER_PRIVATE_KEY provided in development. Using local node account.");
    signer = await provider.getSigner(0);
  } else {
    throw new Error("DEPLOYER_PRIVATE_KEY is required for blockchain operations");
  }

  if (!CONTRACT_ADDRESS) {
    throw new Error("Please set HEALTH_CONTRACT_ADDRESS in backend .env");
  }

  contract = new ethers.Contract(CONTRACT_ADDRESS, CONTRACT_ABI, signer);
  const addr = await signer.getAddress();
  const bal = await provider.getBalance(addr);
  console.log("Blockchain client initialized for contract:", CONTRACT_ADDRESS);
  console.log("Signer:", addr, "Balance:", ethers.formatEther(bal), "ETH");
}

function hashEmergencyToken(rawToken) {
  const str = String(rawToken || "").trim();
  if (/^0x[a-fA-F0-9]{64}$/.test(str)) {
    return str.toLowerCase();
  }
  return ethers.keccak256(ethers.toUtf8Bytes(str)).toLowerCase();
}

async function getAdmin() {
  return await contract.admin();
}

async function registerPatient(patientId) {
  const tx = await contract.registerPatient(patientId);
  return await tx.wait();
}

async function addHealthRecord(patientId, ipfsHash, contentHash) {
  const tx = await contract.addRecord(patientId, ipfsHash, contentHash);
  return await tx.wait();
}

async function grantAccess(patientId, granteeAddress, expiresAt = 0) {
  const tx = await contract.grantAccess(patientId, granteeAddress, expiresAt);
  return await tx.wait();
}

async function revokeAccess(patientId, granteeAddress) {
  const tx = await contract.revokeAccess(patientId, granteeAddress);
  return await tx.wait();
}

async function authorizeEmergency(patientId, responderAddress) {
  const tx = await contract.authorizeEmergency(patientId, responderAddress);
  return await tx.wait();
}

async function deauthorizeEmergency(patientId, responderAddress) {
  const tx = await contract.deauthorizeEmergency(patientId, responderAddress);
  return await tx.wait();
}

async function emergencyAccess(patientId, reason) {
  const tx = await contract.emergencyAccess(patientId, reason);
  return await tx.wait();
}

async function breakGlassAccess(patientId, hashedToken, reason) {
  const tx = await contract.breakGlassAccess(patientId, hashedToken, reason);
  return await tx.wait();
}

async function patientEmergencySOS(patientId, reason) {
  const tx = await contract.patientEmergencySOS(patientId, reason);
  return await tx.wait();
}

async function setEmergencyToken(patientId, hashedToken) {
  const tx = await contract.setEmergencyToken(patientId, hashedToken);
  return await tx.wait();
}

async function isEmergencyAuthorized(patientId, addr) {
  return await contract.isEmergencyAuthorized(patientId, addr);
}

async function hasActiveEmergencyGrant(patientId, accessor) {
  return await contract.hasActiveEmergencyGrant(patientId, accessor);
}

async function getEmergencyGrant(patientId, accessor) {
  const [active, grantedAt, expiresAt, authPath, reason] = await contract.getEmergencyGrant(patientId, accessor);
  return {
    active: Boolean(active),
    grantedAt: Number(grantedAt),
    expiresAt: Number(expiresAt),
    authPath,
    reason,
  };
}

async function hasEmergencyToken(patientId) {
  return await contract.hasEmergencyToken(patientId);
}

async function verifyTransactionReceipt(txHash) {
  if (!provider || !txHash) return null;
  const receipt = await provider.getTransactionReceipt(txHash);
  if (!receipt || Number(receipt.status) !== 1) return null;
  return receipt;
}

async function getPatientRecordIds(patientId) {
  const ids = await contract.getRecordIdsForPatient(patientId);
  return ids.map((i) => Number(i));
}

async function checkAccess(patientId, addr) {
  return await contract.hasAccess(patientId, addr);
}

async function getAuditLog(patientId) {
  const count = await contract.getAuditLogCount();
  const logs = [];
  for (let i = 0; i < Number(count); i++) {
    const entry = await contract.getAuditEntry(i);
    if (entry[1] === patientId) {
      logs.push({
        id: Number(entry[0]),
        patientId: entry[1],
        actor: entry[2],
        action: entry[3],
        detail: entry[4],
        timestamp: Number(entry[5]),
      });
    }
  }
  return logs;
}

module.exports = {
  init,
  hashEmergencyToken,
  getAdmin,
  registerPatient,
  addHealthRecord,
  grantAccess,
  revokeAccess,
  authorizeEmergency,
  deauthorizeEmergency,
  emergencyAccess,
  breakGlassAccess,
  patientEmergencySOS,
  setEmergencyToken,
  isEmergencyAuthorized,
  hasActiveEmergencyGrant,
  getEmergencyGrant,
  hasEmergencyToken,
  verifyTransactionReceipt,
  getPatientRecordIds,
  checkAccess,
  getAuditLog,
};
