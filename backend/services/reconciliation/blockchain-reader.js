// ─────────────────────────────────────────────────────────────────────────────
// blockchain-reader.js — Read-only EVM blockchain adapter for Real-Chain.
//
// Design guarantees:
//   - STRICTLY READ-ONLY: never accesses PRIVATE_KEY, DEMO_INVESTOR_PRIVATE_KEY,
//     or any ethers.Wallet / signer.
//   - Confirmation-depth block pinning: queries state at `targetBlock`
//     (latest - confirmations) so ordinary unconfirmed blocks / lag are never
//     mistaken for financial corruption.
//   - Timeout + retry with exponential backoff + HTTP 429 rate-limit handling.
//   - Tracks rpcCalls and rpcFailures metrics for monitoring & benchmarking.
//   - Supports pluggable custom providers for testing and reuse in other EVM apps.
// ─────────────────────────────────────────────────────────────────────────────

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const ABI_FACTORY = [
  "function usdcToken() view returns (address)",
  "function getPropertiesCount() view returns (uint256)",
  "function properties(uint256) view returns (string name,string location,uint256 valueInr,address propertyToken,address rentalDistribution,address marketplace,address owner)",
];

const ABI_TOKEN = [
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function owner() view returns (address)",
  "function distributionHook() view returns (address)",
  "function decimals() view returns (uint8)",
];

const ABI_USDC = [
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
];

const ABI_RENTAL_COMMON = [
  "function epochCount() view returns (uint256)",
  "function getEpoch(uint256) view returns (uint256 totalAmount,uint256 snapshotTime,uint256 timestamp)",
  "function pendingDividends(address) view returns (uint256)",
  "function usdc() view returns (address)",
  "function propertyToken() view returns (address)",
];

const ABI_RENTAL_V2 = [
  ...ABI_RENTAL_COMMON,
  "function accRewardPerToken() view returns (uint256)",
  "function totalDeposited() view returns (uint256)",
  "function totalClaimed() view returns (uint256)",
  "function totalDust() view returns (uint256)",
  "function accountingState() view returns (uint256 deposited,uint256 claimedAmount,uint256 unclaimed,uint256 dust)",
];

const ABI_MARKET = [
  "function pricePerToken() view returns (uint256)",
  "function getListingCount() view returns (uint256)",
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class RpcError extends Error {
  constructor(message, { code = "RPC_ERROR", retryable = false, cause = null } = {}) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.retryable = retryable;
    this.cause = cause;
  }
}

function classifyRpcError(err) {
  const msg = String(err?.error?.message || err?.message || err || "").toLowerCase();
  const status = err?.status || err?.info?.responseStatus;
  if (err?.code === "RPC_TIMEOUT" || msg.includes("timeout") || msg.includes("timed out")) {
    return { code: "RPC_TIMEOUT", retryable: true };
  }
  if (status === 429 || msg.includes("429") || msg.includes("rate limit") || msg.includes("too many requests")) {
    return { code: "RPC_RATE_LIMITED", retryable: true };
  }
  if (
    err?.code === "ECONNREFUSED" ||
    err?.code === "ENOTFOUND" ||
    err?.code === "ECONNRESET" ||
    err?.code === "NETWORK_ERROR" ||
    msg.includes("econnrefused") ||
    msg.includes("failed to fetch") ||
    msg.includes("could not detect network")
  ) {
    return { code: "RPC_UNREACHABLE", retryable: true };
  }
  if (msg.includes("missing revert data") || msg.includes("call_exception") || err?.code === "CALL_EXCEPTION") {
    return { code: "CALL_EXCEPTION", retryable: false };
  }
  return { code: "RPC_ERROR", retryable: false };
}

function loadDeployedAddresses() {
  const p = path.resolve(__dirname, "../../../deployed-addresses.json");
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, "utf8")); }
  catch { return null; }
}

function resolveRpcUrl(addrs = null, env = process.env) {
  const net = String(addrs?.network || env.VITE_NETWORK_MODE || "").toLowerCase();
  if (net === "local" || net === "localhost" || net === "hardhat") {
    return env.LOCAL_RPC_URL || "http://127.0.0.1:8545";
  }
  return env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org";
}

function withTimeout(promise, timeoutMs, label = "RPC call") {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new RpcError(`${label} timed out after ${timeoutMs}ms`, { code: "RPC_TIMEOUT", retryable: true }));
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

class BlockchainReader {
  constructor({
    provider = null,
    factoryAddress = null,
    usdcAddress = null,
    timeoutMs = 30_000,
    maxRetries = 3,
    retryBaseDelayMs = 500,
    confirmations = 12,
    logger = null,
  } = {}) {
    const deployed = loadDeployedAddresses();
    this.provider = provider || new ethers.JsonRpcProvider(resolveRpcUrl(deployed));
    this.factoryAddress = factoryAddress || process.env.VITE_PROPERTY_FACTORY_ADDRESS || deployed?.factory || null;
    this.usdcAddress = usdcAddress || process.env.VITE_MOCK_USDC_ADDRESS || deployed?.mockUsdc || null;
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
    this.retryBaseDelayMs = retryBaseDelayMs;
    this.confirmations = confirmations;
    this.logger = logger;
    this.metrics = { rpcCalls: 0, rpcFailures: 0, retries: 0 };
  }

  resetMetrics() {
    this.metrics = { rpcCalls: 0, rpcFailures: 0, retries: 0 };
  }

  async _call(label, fn) {
    let lastErr;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      this.metrics.rpcCalls++;
      try {
        return await withTimeout(fn(), this.timeoutMs, label);
      } catch (err) {
        lastErr = err;
        const { code, retryable } = classifyRpcError(err);
        if (retryable && attempt < this.maxRetries) {
          this.metrics.retries++;
          const delay = this.retryBaseDelayMs * Math.pow(2, attempt) * (code === "RPC_RATE_LIMITED" ? 2 : 1);
          if (this.logger) {
            this.logger.warn({ label, code, attempt: attempt + 1, delay }, "reconciliation: retrying RPC call");
          }
          await sleep(delay);
          continue;
        }
        this.metrics.rpcFailures++;
        throw new RpcError(`${label} failed: ${err?.message || err}`, { code, retryable, cause: err });
      }
    }
    this.metrics.rpcFailures++;
    throw lastErr;
  }

  async getChainContext(confirmationsOverride = null) {
    const confirmations = confirmationsOverride != null ? confirmationsOverride : this.confirmations;
    const [network, latestBlock] = await Promise.all([
      this._call("getNetwork", () => this.provider.getNetwork()),
      this._call("getBlockNumber", () => this.provider.getBlockNumber()),
    ]);
    const targetBlockNumber = Math.max(0, Number(latestBlock) - Number(confirmations));
    const block = await this._call(`getBlock(${targetBlockNumber})`, () => this.provider.getBlock(targetBlockNumber));
    return {
      chainId: Number(network.chainId),
      latestBlockNumber: Number(latestBlock),
      confirmations: Number(confirmations),
      targetBlockNumber,
      targetBlockHash: block?.hash ? String(block.hash).toLowerCase() : null,
      targetBlockTimestamp: block?.timestamp != null ? Number(block.timestamp) : null,
    };
  }

  async getBlockHeader(blockNumber) {
    const block = await this._call(`getBlock(${blockNumber})`, () => this.provider.getBlock(Number(blockNumber)));
    if (!block) return null;
    return {
      number: Number(block.number),
      hash: block.hash ? String(block.hash).toLowerCase() : null,
      parentHash: block.parentHash ? String(block.parentHash).toLowerCase() : null,
      timestamp: block.timestamp != null ? Number(block.timestamp) : null,
    };
  }

  async getTransactionReceipt(txHash) {
    return this._call(`getTransactionReceipt(${txHash})`, () => this.provider.getTransactionReceipt(txHash));
  }

  async getPropertyCount(blockTag = "latest") {
    if (!this.factoryAddress) {
      throw new RpcError("PropertyFactory address is not configured", { code: "CONFIG_ERROR", retryable: false });
    }
    const factory = new ethers.Contract(this.factoryAddress, ABI_FACTORY, this.provider);
    const count = await this._call("factory.getPropertiesCount", () => factory.getPropertiesCount({ blockTag }));
    return Number(count);
  }

  async getPropertyOnChain(propertyId, blockTag = "latest") {
    if (!this.factoryAddress) {
      throw new RpcError("PropertyFactory address is not configured", { code: "CONFIG_ERROR", retryable: false });
    }
    const factory = new ethers.Contract(this.factoryAddress, ABI_FACTORY, this.provider);
    const p = await this._call(`factory.properties(${propertyId})`, () => factory.properties(propertyId, { blockTag }));
    return {
      propertyId: Number(propertyId),
      name: p.name,
      location: p.location,
      valueInr: BigInt(p.valueInr).toString(),
      tokenAddress: String(p.propertyToken).toLowerCase(),
      rentalAddress: String(p.rentalDistribution).toLowerCase(),
      marketAddress: String(p.marketplace).toLowerCase(),
      owner: String(p.owner).toLowerCase(),
    };
  }

  /**
   * Read full authoritative financial snapshot for a single property at a pinned
   * blockTag (typically `targetBlockNumber`).
   */
  async readPropertySnapshot(propertyMeta, { wallets = [], blockTag = "latest", maxEpochs = 500 } = {}) {
    const token = new ethers.Contract(propertyMeta.tokenAddress, ABI_TOKEN, this.provider);
    const rental = new ethers.Contract(propertyMeta.rentalAddress, ABI_RENTAL_V2, this.provider);
    const market = new ethers.Contract(propertyMeta.marketAddress, ABI_MARKET, this.provider);

    const [totalSupply, ownerBalance, tokenOwner, distributionHook, pricePerToken, epochCountRaw] = await Promise.all([
      this._call(`token.totalSupply(${propertyMeta.propertyId})`, () => token.totalSupply({ blockTag })),
      this._call(`token.balanceOf(owner,${propertyMeta.propertyId})`, () => token.balanceOf(propertyMeta.owner, { blockTag })),
      this._call(`token.owner(${propertyMeta.propertyId})`, () => token.owner({ blockTag })),
      this._call(`token.distributionHook(${propertyMeta.propertyId})`, () => token.distributionHook({ blockTag })).catch(() => ethers.ZeroAddress),
      this._call(`market.pricePerToken(${propertyMeta.propertyId})`, () => market.pricePerToken({ blockTag })),
      this._call(`rental.epochCount(${propertyMeta.propertyId})`, () => rental.epochCount({ blockTag })),
    ]);

    const epochCount = Number(epochCountRaw);
    const isV2 = Boolean(
      distributionHook &&
      String(distributionHook).toLowerCase() !== ethers.ZeroAddress.toLowerCase() &&
      String(distributionHook).toLowerCase() === String(propertyMeta.rentalAddress).toLowerCase()
    );

    // Resolve USDC address from contract or fallback to configured address
    let usdcAddress = this.usdcAddress;
    if (!usdcAddress) {
      usdcAddress = await this._call(`rental.usdc(${propertyMeta.propertyId})`, () => rental.usdc({ blockTag }));
    }
    const usdc = new ethers.Contract(usdcAddress, ABI_USDC, this.provider);
    const rentalUsdcBalance = await this._call(
      `usdc.balanceOf(rental,${propertyMeta.propertyId})`,
      () => usdc.balanceOf(propertyMeta.rentalAddress, { blockTag })
    );

    // Read V2 accumulator accounting state if applicable
    let accounting = null;
    if (isV2) {
      const [deposited, claimedAmount, unclaimed, dust] = await this._call(
        `rentalV2.accountingState(${propertyMeta.propertyId})`,
        () => rental.accountingState({ blockTag })
      );
      const accRewardPerToken = await this._call(
        `rentalV2.accRewardPerToken(${propertyMeta.propertyId})`,
        () => rental.accRewardPerToken({ blockTag })
      );
      accounting = {
        engine: "V2",
        totalDeposited: BigInt(deposited).toString(),
        totalClaimed: BigInt(claimedAmount).toString(),
        unclaimed: BigInt(unclaimed).toString(),
        totalDust: BigInt(dust).toString(),
        accRewardPerToken: BigInt(accRewardPerToken).toString(),
        contractUsdcBalance: BigInt(rentalUsdcBalance).toString(),
      };
    } else {
      accounting = {
        engine: "V1",
        contractUsdcBalance: BigInt(rentalUsdcBalance).toString(),
      };
    }

    // Read epochs (bounded to maxEpochs to prevent unbounded RPC loops)
    const epochsToRead = Math.min(epochCount, maxEpochs);
    const epochs = [];
    let totalEpochDeposited = 0n;
    for (let i = 0; i < epochsToRead; i++) {
      // eslint-disable-next-line no-await-in-loop
      const [totalAmount, snapshotTime, timestamp] = await this._call(
        `rental.getEpoch(${propertyMeta.propertyId},${i})`,
        () => rental.getEpoch(i, { blockTag })
      );
      const amt = BigInt(totalAmount);
      totalEpochDeposited += amt;
      epochs.push({
        epochIndex: i,
        amountRaw: amt.toString(),
        snapshotTime: Number(snapshotTime),
        timestamp: Number(timestamp),
      });
    }
    accounting.totalEpochDeposited = totalEpochDeposited.toString();

    // Read wallet balances & pending dividends (deduplicated)
    const uniqueWallets = Array.from(new Set(wallets.map((w) => String(w).toLowerCase()).filter(Boolean)));
    const balances = {};
    const pendingDividends = {};
    for (const w of uniqueWallets) {
      // eslint-disable-next-line no-await-in-loop
      const [bal, pending] = await Promise.all([
        this._call(`token.balanceOf(${propertyMeta.propertyId},${w.slice(0, 8)})`, () => token.balanceOf(w, { blockTag })),
        this._call(`rental.pendingDividends(${propertyMeta.propertyId},${w.slice(0, 8)})`, () => rental.pendingDividends(w, { blockTag })),
      ]);
      balances[w] = BigInt(bal).toString();
      pendingDividends[w] = BigInt(pending).toString();
    }

    return {
      propertyId: propertyMeta.propertyId,
      engine: isV2 ? "V2" : "V1",
      tokenAddress: propertyMeta.tokenAddress.toLowerCase(),
      rentalAddress: propertyMeta.rentalAddress.toLowerCase(),
      marketAddress: propertyMeta.marketAddress.toLowerCase(),
      usdcAddress: String(usdcAddress).toLowerCase(),
      owner: String(tokenOwner).toLowerCase(),
      totalSupplyRaw: BigInt(totalSupply).toString(),
      ownerBalanceRaw: BigInt(ownerBalance).toString(),
      pricePerTokenRaw: BigInt(pricePerToken).toString(),
      epochCount,
      epochsTruncated: epochCount > maxEpochs,
      epochs,
      accounting,
      balances,
      pendingDividends,
    };
  }
}

module.exports = {
  BlockchainReader,
  RpcError,
  classifyRpcError,
  resolveRpcUrl,
  loadDeployedAddresses,
  withTimeout,
  ABI_FACTORY,
  ABI_TOKEN,
  ABI_USDC,
  ABI_RENTAL_COMMON,
  ABI_RENTAL_V2,
  ABI_MARKET,
};
