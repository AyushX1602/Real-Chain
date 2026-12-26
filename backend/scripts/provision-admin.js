#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// backend/scripts/provision-admin.js — Secure server-only CLI tool to create
// or promote an authorized Real-Chain admin account in MongoDB.
//
// SECURITY:
//   - NEVER exposed as a public HTTP endpoint.
//   - Public /api/auth/signup strictly forbids role="admin".
//   - Never prints passwords or secrets to stdout.
//   - Uses the exact same scrypt salted password hash as routes/auth.js.
//
// Usage:
//   node scripts/provision-admin.js --email admin@realchain.local --password "<strong-password>"
//   ADMIN_EMAIL=admin@realchain.local ADMIN_PASSWORD="<strong-password>" node scripts/provision-admin.js
//   node scripts/provision-admin.js --email existing@example.com --promote-existing
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require("crypto");
const path = require("path");
const mongoose = require("mongoose");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const AuthUser = require("../models/AuthUser");

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_ADMIN_PASSWORD_LENGTH = 10;

function parseArgs(argv) {
  const args = { email: "", password: "", promoteExisting: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--email" && argv[i + 1]) {
      args.email = String(argv[++i]).trim().toLowerCase();
    } else if (token === "--password" && argv[i + 1]) {
      args.password = String(argv[++i]);
    } else if (token === "--promote-existing") {
      args.promoteExisting = true;
    }
  }
  if (!args.email && process.env.ADMIN_EMAIL) {
    args.email = String(process.env.ADMIN_EMAIL).trim().toLowerCase();
  }
  if (!args.password && process.env.ADMIN_PASSWORD) {
    args.password = String(process.env.ADMIN_PASSWORD);
  }
  return args;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

async function main() {
  const { email, password, promoteExisting } = parseArgs(process.argv.slice(2));

  if (!EMAIL_RX.test(email)) {
    console.error("Error: Provide a valid email via --email <email> or ADMIN_EMAIL.");
    process.exit(1);
  }

  const uri = process.env.MONGODB_URI || "mongodb://localhost:27017/realchain";
  await mongoose.connect(uri);

  try {
    const existing = await AuthUser.findOne({ email });

    if (existing) {
      if (promoteExisting) {
        existing.role = "admin";
        await existing.save();
        console.log(`Admin access granted to existing account: ${email} (role: admin)`);
        return;
      }
      if (!password) {
        console.error(
          `Account ${email} already exists (role: ${existing.role}). ` +
          `Re-run with --promote-existing to elevate it, or supply --password to update its password and role.`
        );
        process.exitCode = 1;
        return;
      }
      if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
        console.error(`Error: Admin password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`);
        process.exitCode = 1;
        return;
      }
      existing.role = "admin";
      existing.passwordHash = hashPassword(password);
      await existing.save();
      console.log(`Updated existing account to admin: ${email} (role: admin)`);
      return;
    }

    if (promoteExisting) {
      console.error(`Error: Cannot use --promote-existing because ${email} does not exist yet.`);
      process.exitCode = 1;
      return;
    }

    if (!password || password.length < MIN_ADMIN_PASSWORD_LENGTH) {
      console.error(`Error: Admin password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`);
      process.exitCode = 1;
      return;
    }

    await AuthUser.create({
      email,
      role: "admin",
      passwordHash: hashPassword(password),
      lastLoginAt: null,
    });
    console.log(`Created admin account: ${email} (role: admin)`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error("Admin provisioning failed:", err.message);
  process.exit(1);
});
