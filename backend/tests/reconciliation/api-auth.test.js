const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createAuthMiddleware, isReconciliationAdminUser } = require("../../middleware/reconciliationAuth");
const authRouter = require("../../routes/auth");
const { loadReconciliationConfig } = require("../../config/reconciliation");

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
  };
  return res;
}

describe("reconciliation RBAC middleware", () => {
  const readMw = createAuthMiddleware({
    requireRepairPrivilege: false,
    configProvider: () => loadReconciliationConfig({
      RECONCILIATION_ADMIN_EMAILS: "ops@realchain.dev",
      RECONCILIATION_ALLOW_OWNER_READ: "true",
      RECONCILIATION_ALLOW_OWNER_REPAIR: "false",
    }),
  });
  const repairMw = createAuthMiddleware({
    requireRepairPrivilege: true,
    configProvider: () => loadReconciliationConfig({
      RECONCILIATION_ADMIN_EMAILS: "ops@realchain.dev",
      RECONCILIATION_ALLOW_OWNER_READ: "true",
      RECONCILIATION_ALLOW_OWNER_REPAIR: "false",
    }),
  });

  it("rejects unauthenticated requests with 401", () => {
    const req = { header: () => "" };
    const res = mockRes();
    let called = false;
    repairMw(req, res, () => { called = true; });
    assert.equal(called, false);
    assert.equal(res.statusCode, 401);
  });

  it("rejects investor repair and read attempts with 403", () => {
    const token = authRouter.signJwt({ sub: "inv1", email: "inv@test.com", role: "investor" });
    const req = { header: (h) => (h.toLowerCase() === "authorization" ? `Bearer ${token}` : "") };

    const resRead = mockRes();
    readMw(req, resRead, () => {});
    assert.equal(resRead.statusCode, 403);

    const resRepair = mockRes();
    repairMw(req, resRepair, () => {});
    assert.equal(resRepair.statusCode, 403);
  });

  it("allows owner read-only access but blocks owner repair when allowOwnerRepair=false", () => {
    const token = authRouter.signJwt({ sub: "own1", email: "owner@test.com", role: "owner" });
    const req = { header: (h) => (h.toLowerCase() === "authorization" ? `Bearer ${token}` : "") };

    let readAllowed = false;
    readMw(req, mockRes(), () => { readAllowed = true; });
    assert.equal(readAllowed, true);

    const resRepair = mockRes();
    repairMw(req, resRepair, () => {});
    assert.equal(resRepair.statusCode, 403);
  });

  it("allows role=admin and allowlisted emails for repair operations", () => {
    const adminToken = authRouter.signJwt({ sub: "adm1", email: "admin@realchain.dev", role: "admin" });
    const reqAdmin = { header: (h) => (h.toLowerCase() === "authorization" ? `Bearer ${adminToken}` : "") };
    let adminAllowed = false;
    repairMw(reqAdmin, mockRes(), () => { adminAllowed = true; });
    assert.equal(adminAllowed, true);

    const allowToken = authRouter.signJwt({ sub: "ops1", email: "ops@realchain.dev", role: "owner" });
    const reqAllow = { header: (h) => (h.toLowerCase() === "authorization" ? `Bearer ${allowToken}` : "") };
    let allowAllowed = false;
    repairMw(reqAllow, mockRes(), () => { allowAllowed = true; });
    assert.equal(allowAllowed, true);
  });

  it("allows allowlisted wallets for reconciliation admin access", () => {
    const cfg = loadReconciliationConfig({
      RECONCILIATION_ADMIN_WALLETS: "0x1111111111111111111111111111111111111111",
    });
    const mw = createAuthMiddleware({
      requireRepairPrivilege: true,
      configProvider: () => cfg,
    });
    const walletToken = authRouter.signJwt({
      sub: "w1",
      email: "user@test.com",
      role: "owner",
      assetWallet: "0x1111111111111111111111111111111111111111",
    });
    const req = { header: (h) => (h.toLowerCase() === "authorization" ? `Bearer ${walletToken}` : "") };
    let allowed = false;
    mw(req, mockRes(), () => { allowed = true; });
    assert.equal(allowed, true);
  });

  it("public signup ROLES strictly forbids admin self-registration", () => {
    assert.equal(authRouter.ROLES.has("admin"), false);
    assert.equal(authRouter.ROLES.has("owner"), true);
    assert.equal(authRouter.ROLES.has("investor"), true);
    assert.equal(authRouter.ROLES.has("tenant"), true);
  });

  it("isReconciliationAdminUser matches backend RBAC rules for all roles", () => {
    const cfg = loadReconciliationConfig({
      RECONCILIATION_ADMIN_EMAILS: "ops@realchain.dev",
      RECONCILIATION_ADMIN_WALLETS: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    assert.equal(isReconciliationAdminUser({ role: "admin", email: "a@b.com" }, cfg), true);
    assert.equal(isReconciliationAdminUser({ role: "owner", email: "ops@realchain.dev" }, cfg), true);
    assert.equal(
      isReconciliationAdminUser({ role: "investor", assetWallet: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, cfg),
      true
    );
    assert.equal(isReconciliationAdminUser({ role: "owner", email: "regular-owner@b.com" }, cfg), false);
    assert.equal(isReconciliationAdminUser({ role: "investor", email: "inv@b.com" }, cfg), false);
    assert.equal(isReconciliationAdminUser({ role: "tenant", email: "ten@b.com" }, cfg), false);
    assert.equal(isReconciliationAdminUser(null, cfg), false);
  });

  it("rejects tampered JWT payload claiming role=admin", () => {
    const invToken = authRouter.signJwt({ sub: "inv1", email: "inv@test.com", role: "investor" });
    const [h, , s] = invToken.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ sub: "inv1", email: "inv@test.com", role: "admin", exp: Math.floor(Date.now() / 1000) + 3600 }))
      .toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    const forged = `${h}.${forgedPayload}.${s}`;
    const req = { header: (hdr) => (hdr.toLowerCase() === "authorization" ? `Bearer ${forged}` : "") };
    const res = mockRes();
    let allowed = false;
    repairMw(req, res, () => { allowed = true; });
    assert.equal(allowed, false);
    assert.equal(res.statusCode, 401);
  });
});
