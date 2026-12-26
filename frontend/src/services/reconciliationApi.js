// ─────────────────────────────────────────────────────────────────────────────
// reconciliationApi.js — Typed-ish fetch wrapper for /api/admin/reconciliation
// Uses the existing JWT stored by AuthContext.
// ─────────────────────────────────────────────────────────────────────────────

import { BACKEND_URL } from "../config/contracts";

const BASE = `${BACKEND_URL}/api/admin/reconciliation`;

function authHeaders(token, extra = {}) {
  const headers = { ...extra };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function request(path, { token, method = "GET", body = null } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: authHeaders(token, body ? { "Content-Type": "application/json" } : {}),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function toQuery(params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "" && v !== "ALL") qs.set(k, String(v));
  });
  const s = qs.toString();
  return s ? `?${s}` : "";
}

export const reconciliationApi = {
  getHealth: (token) => request("/health", { token }),
  getSummary: (token) => request("/summary", { token }),
  getRuns: (token, params) => request(`/runs${toQuery(params)}`, { token }),
  getDiscrepancies: (token, params) => request(`/discrepancies${toQuery(params)}`, { token }),
  getDiscrepancy: (token, id) => request(`/discrepancies/${encodeURIComponent(id)}`, { token }),
  getAuditLogs: (token, params) => request(`/audit-logs${toQuery(params)}`, { token }),
  syncNow: (token) => request("/sync-now", { token, method: "POST" }),
  triggerRun: (token, payload = {}) => request("/run", { token, method: "POST", body: payload }),
  previewRepair: (token, id) => request(`/discrepancies/${encodeURIComponent(id)}/preview`, { token, method: "POST" }),
  repairDiscrepancy: (token, id, payload = {}) =>
    request(`/discrepancies/${encodeURIComponent(id)}/repair`, { token, method: "POST", body: payload }),
  exportUrl: (format = "csv", params = {}) => `${BASE}/export${toQuery({ ...params, format })}`,
  async downloadExport(token, format = "csv", params = {}) {
    const res = await fetch(`${BASE}/export${toQuery({ ...params, format })}`, {
      headers: authHeaders(token),
    });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `reconciliation-report-${Date.now()}.${format === "csv" ? "csv" : "json"}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
