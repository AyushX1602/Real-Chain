# Contributing to RealChain

Thanks for your interest in contributing to **RealChain**!

## Local Development Setup

1. Fork the repository and clone your fork:
   ```bash
   git clone https://github.com/<your-username>/Real-Chain.git
   cd Real-Chain
   ```
2. Install dependencies:
   ```bash
   npm install
   cd backend && npm install && cd ..
   cd frontend && npm install --legacy-peer-deps && cd ..
   cp .env.example .env
   ```
3. Run the smart contract test suite before making changes:
   ```bash
   npx hardhat test
   ```

## Guidelines

- **Smart contracts (`contracts/`):** Keep changes covered by Hardhat tests in `test/`. For gas-sensitive paths (`RentalDistributionV2.sol`, `PropertyToken.sol`), run `test/V1VsV2Benchmark.test.js` and `test/GasBenchmark.test.js` to verify there are no unintended regressions.
- **Backend (`backend/`):** Ensure endpoints degrade gracefully when MongoDB is unavailable via `backend/utils/fallbackStore.js`. Never accept arbitrary contract addresses or raw calldata in `/api/sandbox/execute`.
- **Frontend (`frontend/`):** Verify both **Sandbox Mode** and wallet-connected flows build cleanly (`cd frontend && npm run build`).
- **Pull Requests:** Keep PRs focused on one issue or feature, include a clear summary, and confirm CI passes.
