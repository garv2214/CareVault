const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("HealthRecord Contract", function () {
  let contract, owner, doctor, responder, unauthorized;

  beforeEach(async function () {
    [owner, doctor, responder, unauthorized] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("HealthRecord");
    contract = await Factory.deploy();
    await contract.waitForDeployment();
  });

  it("Should deploy correctly and set admin", async function () {
    expect(await contract.getAddress()).to.be.properAddress;
    expect(await contract.admin()).to.equal(owner.address);
    expect(await contract.EMERGENCY_WINDOW()).to.equal(7200n);
  });

  it("Should register patient and add record with content hash", async function () {
    await contract.registerPatient("PAT001");
    await contract.addRecord("PAT001", "ipfsHash123", "contentHash456");

    const ids = await contract.getRecordIdsForPatient("PAT001");
    expect(ids.length).to.equal(1);

    const owner_addr = await contract.getPatientOwner("PAT001");
    expect(owner_addr).to.equal(owner.address);

    const record = await contract.getRecordById(0);
    expect(record[1]).to.equal("PAT001");
    expect(record[2]).to.equal("ipfsHash123");
    expect(record[3]).to.equal("contentHash456");
  });

  it("Should prevent duplicate registration of same patientId or wallet", async function () {
    await contract.registerPatient("PAT001");
    await expect(contract.connect(doctor).registerPatient("PAT001")).to.be.revertedWith("Patient already registered");
    await expect(contract.registerPatient("PAT002")).to.be.revertedWith("Wallet already linked");
  });

  it("Should grant, check, and revoke access correctly", async function () {
    await contract.registerPatient("PAT001");
    const expires = Math.floor(Date.now() / 1000) + 3600;
    await contract.grantAccess("PAT001", doctor.address, expires);

    expect(await contract.hasAccess("PAT001", doctor.address)).to.equal(true);
    expect(await contract.hasAccess("PAT001", unauthorized.address)).to.equal(false);

    // Revoke
    await contract.revokeAccess("PAT001", doctor.address);
    expect(await contract.hasAccess("PAT001", doctor.address)).to.equal(false);
  });

  it("Should enforce Path A pre-authorized responder emergency access with 2-hour on-chain grant expiry", async function () {
    await contract.registerPatient("PAT001");
    await contract.authorizeEmergency("PAT001", responder.address);
    expect(await contract.isEmergencyAuthorized("PAT001", responder.address)).to.equal(true);

    // Unauthorized caller blocked on Path A
    await expect(
      contract.connect(unauthorized).emergencyAccess("PAT001", "Cardiac emergency")
    ).to.be.revertedWith("Not emergency-authorized");

    // Empty reason blocked
    await expect(
      contract.connect(responder).emergencyAccess("PAT001", "")
    ).to.be.revertedWith("Reason required");

    await contract.connect(responder).emergencyAccess("PAT001", "Cardiac emergency");
    expect(await contract.hasActiveEmergencyGrant("PAT001", responder.address)).to.equal(true);

    const [active, grantedAt, expiresAt, authPath, reason] = await contract.getEmergencyGrant("PAT001", responder.address);
    expect(active).to.equal(true);
    expect(expiresAt - grantedAt).to.equal(7200n);
    expect(authPath).to.equal("PRE_AUTHORIZED");
    expect(reason).to.equal("Cardiac emergency");

    // Advance EVM time past the 2-hour window -> grant expires on-chain
    await ethers.provider.send("evm_increaseTime", [7201]);
    await ethers.provider.send("evm_mine");
    expect(await contract.hasActiveEmergencyGrant("PAT001", responder.address)).to.equal(false);

    // Deauthorize blocks future access
    await contract.deauthorizeEmergency("PAT001", responder.address);
    expect(await contract.isEmergencyAuthorized("PAT001", responder.address)).to.equal(false);
    await expect(
      contract.connect(responder).emergencyAccess("PAT001", "Cardiac emergency")
    ).to.be.revertedWith("Not emergency-authorized");
  });

  it("Should enforce Path B break-glass token validation, reject unset tokens, and expire after 2 hours", async function () {
    await contract.registerPatient("PAT001");

    // Unconfigured emergency token MUST be rejected even with empty hash
    await expect(
      contract.connect(unauthorized).breakGlassAccess("PAT001", "", "Bypass attempt")
    ).to.be.revertedWith("Emergency token not configured");

    const secretToken = "SECRET_EMERGENCY_KEY_999";
    const hashedToken = ethers.keccak256(ethers.toUtf8Bytes(secretToken));

    await contract.setEmergencyToken("PAT001", hashedToken);
    expect(await contract.hasEmergencyToken("PAT001")).to.equal(true);

    // Valid break glass access by non-pre-authorized responder with right token
    await contract.connect(unauthorized).breakGlassAccess("PAT001", hashedToken, "Patient unconscious on highway");
    expect(await contract.hasActiveEmergencyGrant("PAT001", unauthorized.address)).to.equal(true);

    const [active, grantedAt, expiresAt, authPath, reason] = await contract.getEmergencyGrant("PAT001", unauthorized.address);
    expect(active).to.equal(true);
    expect(expiresAt - grantedAt).to.equal(7200n);
    expect(authPath).to.equal("BREAK_GLASS");
    expect(reason).to.equal("Patient unconscious on highway");

    // Advance past 2-hour window -> expired
    await ethers.provider.send("evm_increaseTime", [7201]);
    await ethers.provider.send("evm_mine");
    expect(await contract.hasActiveEmergencyGrant("PAT001", unauthorized.address)).to.equal(false);

    // Invalid token attempt reverts
    const wrongHashed = ethers.keccak256(ethers.toUtf8Bytes("WRONG_TOKEN"));
    await expect(
      contract.connect(unauthorized).breakGlassAccess("PAT001", wrongHashed, "Unauthorized attempt")
    ).to.be.revertedWith("Invalid emergency token");
  });

  it("Should allow patient-initiated SOS with 2-hour window and immutable audit entry", async function () {
    await contract.registerPatient("PAT001");
    await contract.patientEmergencySOS("PAT001", "SOS button activated by patient");
    expect(await contract.hasActiveEmergencyGrant("PAT001", owner.address)).to.equal(true);

    const count = await contract.getAuditLogCount();
    const lastEntry = await contract.getAuditEntry(Number(count) - 1);
    expect(lastEntry[1]).to.equal("PAT001");
    expect(lastEntry[3]).to.equal("PATIENT_SOS");
    expect(lastEntry[4]).to.equal("SOS button activated by patient");
  });

  it("Should maintain on-chain audit trail", async function () {
    await contract.registerPatient("PAT001");
    await contract.addRecord("PAT001", "ipfs-abc", "sha-123");
    await contract.grantAccess("PAT001", doctor.address, 0);

    const count = await contract.getAuditLogCount();
    expect(Number(count)).to.be.greaterThanOrEqual(3);

    const firstEntry = await contract.getAuditEntry(0);
    expect(firstEntry[1]).to.equal("PAT001");
    expect(firstEntry[3]).to.equal("PATIENT_REGISTERED");
  });
});
