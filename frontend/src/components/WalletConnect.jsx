// frontend/src/components/WalletConnect.jsx
import React, { useState, useEffect, useCallback } from "react";
import { ethers } from "ethers";
import HealthRecordABI from "../abi/HealthRecord.json";

const CONTRACT_ADDRESS = process.env.REACT_APP_CONTRACT_ADDRESS || "";

export default function WalletConnect({ onConnect, onDisconnect }) {
  const [account, setAccount] = useState(null);

  const handleDisconnect = useCallback(() => {
    setAccount(null);
    if (onDisconnect) {
      onDisconnect();
    }
  }, [onDisconnect]);

  const hydrateWallet = useCallback(async (rawAddress) => {
    const acc = ethers.getAddress(rawAddress);
    setAccount(acc);

    const ethProvider = new ethers.BrowserProvider(window.ethereum);
    const signerObj = await ethProvider.getSigner();

    let contractInstance = null;
    if (CONTRACT_ADDRESS) {
      contractInstance = new ethers.Contract(CONTRACT_ADDRESS, HealthRecordABI.abi, signerObj);
    }

    if (onConnect) {
      onConnect({ account: acc, signer: signerObj, contract: contractInstance, provider: ethProvider });
    }
  }, [onConnect]);

  const connectWallet = useCallback(async () => {
    if (!window.ethereum) {
      alert("MetaMask not detected. Please install MetaMask.");
      return;
    }

    try {
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      if (accounts.length > 0) {
        await hydrateWallet(accounts[0]);
      }
    } catch (err) {
      console.error("Connect error:", err);
      alert("Failed to connect wallet: " + err.message);
    }
  }, [hydrateWallet]);

  const checkConnection = useCallback(async () => {
    if (window.ethereum) {
      try {
        const accounts = await window.ethereum.request({ method: "eth_accounts" });
        if (accounts.length > 0) {
          await hydrateWallet(accounts[0]);
        }
      } catch (err) {
        console.error("Check connection error:", err);
      }
    }
  }, [hydrateWallet]);

  useEffect(() => {
    if (typeof window.ethereum === "undefined") return undefined;

    const handleAccountsChanged = async (accounts) => {
      if (accounts.length > 0) {
        try {
          await hydrateWallet(accounts[0]);
        } catch (err) {
          console.error("Account refresh error:", err);
        }
      } else {
        handleDisconnect();
      }
    };

    const handleChainChanged = () => {
      window.location.reload();
    };

    window.ethereum.on("accountsChanged", handleAccountsChanged);
    window.ethereum.on("chainChanged", handleChainChanged);

    checkConnection();

    return () => {
      if (window.ethereum?.removeListener) {
        window.ethereum.removeListener("accountsChanged", handleAccountsChanged);
        window.ethereum.removeListener("chainChanged", handleChainChanged);
      }
    };
  }, [checkConnection, handleDisconnect, hydrateWallet]);

  return (
    <div className="wallet-connect">
      {account ? (
        <div className="wallet-pill">
          <span className="wallet-dot" aria-hidden="true" />
          <div className="wallet-pill-meta">
            <span className="wallet-pill-label">Wallet Connected</span>
            <span className="wallet-address">
              {account.slice(0, 6)}...{account.slice(-4)}
            </span>
          </div>
          <button
            type="button"
            onClick={handleDisconnect}
            className="wallet-disconnect-icon"
            title="Disconnect Wallet"
            aria-label="Disconnect Wallet"
          >
            ✕
          </button>
        </div>
      ) : (
        <button type="button" onClick={connectWallet} className="btn-connect">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="6" width="20" height="14" rx="3" stroke="currentColor" strokeWidth="2" />
            <path d="M16 13H18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
          Connect Wallet
        </button>
      )}
    </div>
  );
}
