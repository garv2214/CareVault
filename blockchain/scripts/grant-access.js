const hre = require("hardhat");

async function main() {
  const contractAddress = process.env.CONTRACT_ADDRESS;
  const patientId = process.env.PATIENT_ID || "PAT001";
  const doctorAddress = process.env.DOCTOR_ADDRESS;
  const expiresAt = Number(process.env.EXPIRES_AT || 0);

  if (!contractAddress || !doctorAddress) {
    throw new Error("CONTRACT_ADDRESS and DOCTOR_ADDRESS environment variables are required");
  }

  const health = await hre.ethers.getContractAt("HealthRecord", contractAddress);

  const tx = await health.grantAccess(patientId, doctorAddress, expiresAt);
  await tx.wait();

  console.log("✔ Access granted to doctor:", doctorAddress, "expiresAt:", expiresAt);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
