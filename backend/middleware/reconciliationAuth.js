// ─────────────────────────────────────────────────────────────────────────────
// reconciliationAuth.js — RBAC middleware for /api/admin/reconciliation/*.
//
// Reuses the existing HMAC-SHA256 JWT verification from routes/auth.js.
// Access rules:
//   - Always allowed: role === "admin", email in RECONCILIATION_ADMIN_EMAILS,
//     or wallet in RECONCILIATION_ADMIN_WALLETS.
//   - Read endpoints: additionally allow role === "owner" when
//     RECONCILIATION_ALLOW_OWNER_READ is true (default true — matches
//     Real-Chain's /admin route convention).
//   - Mutating/repair endpoints: strictly require admin role, allowlist, OR
//     explicit RECONCILIATION_ALLOW_OWNER_REPAIR=true.
//   - Unauthenticated / investor / tenant callers are ALWAYS rejected (401/403).
// ─────────────────────────────────────────────────────────────────────────────

const { loadReconciliationConfig } = require("../config/reconciliation");
const authRouter = require("../routes/auth");

function extractBearer(req) {
  const raw = req.header("authorization") || "";
  return raw.toLowerCase().startsWith("bearer ") ? raw.slice(7).trim() : "";
}

function isAllowlisted(auth, config) {
  const email = String(auth?.email || "").toLowerCase();
  const wallet = String(auth?.wallet || auth?.assetWallet || "").toLowerCase();
  if (email && config.adminEmails.includes(email)) return true;
  if (wallet && config.adminWallets.includes(wallet)) return true;
  return false;
}

/**
 * Single authoritative predicate determining whether an authenticated user
 * has Reconciliation Admin privileges (either role === "admin" OR listed in
 * RECONCILIATION_ADMIN_EMAILS / RECONCILIATION_ADMIN_WALLETS).
 */
function isReconciliationAdminUser(user, config = loadReconciliationConfig()) {
  if (!user) return false;
  const role = String(user.role || "").toLowerCase();
  if (role === "admin") return true;
  return isAllowlisted(user, config);
}

function createAuthMiddleware({ requireRepairPrivilege = false, configProvider = loadReconciliationConfig, verifyJwtFn = null } = {}) {
  return (req, res, next) => {
    const token = extractBearer(req);
    if (!token) {
      return res.status(401).json({ error: "Authentication required (missing bearer token)" });
    }

    let auth;
    try {
      const verifier = verifyJwtFn || authRouter.verifyJwt;
      auth = verifier(token);
    } catch (err) {
      return res.status(401).json({ error: err.message || "Invalid or expired token" });
    }

    const config = configProvider();
    const role = String(auth?.role || "").toLowerCase();
    const allowlisted = isAllowlisted(auth, config);
    const isAdmin = role === "admin" || allowlisted;
    const isOwner = role === "owner";

    if (isAdmin) {
      req.auth = auth;
      req.actor = auth.email || auth.wallet || auth.sub || "admin";
      req.actorRole = role || "admin";
      return next();
    }

    if (requireRepairPrivilege) {
      if (isOwner && config.allowOwnerRepair) {
        req.auth = auth;
        req.actor = auth.email || auth.wallet || auth.sub || "owner";
        req.actorRole = "owner";
        return next();
      }
      return res.status(403).json({ error: "Administrator privileges required for reconciliation repairs" });
    }

    if (isOwner && config.allowOwnerRead) {
      req.auth = auth;
      req.actor = auth.email || auth.wallet || auth.sub || "owner";
      req.actorRole = "owner";
      return next();
    }

    return res.status(403).json({ error: "Administrator privileges required to access reconciliation data" });
  };
}

const requireReconciliationRead = createAuthMiddleware({ requireRepairPrivilege: false });
const requireReconciliationAdmin = createAuthMiddleware({ requireRepairPrivilege: true });

module.exports = {
  createAuthMiddleware,
  isAllowlisted,
  isReconciliationAdminUser,
  requireReconciliationRead,
  requireReconciliationAdmin,
};
