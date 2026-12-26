import React, { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../context/AuthContext";
import { reconciliationApi } from "../../services/reconciliationApi";
import HealthOverview, { TechnicalMetricsStrip } from "../../components/reconciliation/HealthOverview";
import ReconciliationCharts from "../../components/reconciliation/ReconciliationCharts";
import DiscrepancyTable from "../../components/reconciliation/DiscrepancyTable";
import Icon from "../../components/Icon";
import {
  describeDiscrepancyPlain,
  describeState,
  formatActionLabel,
  formatCategoryLabel,
  formatEntityLabel,
  formatHumanValue,
  formatSimpleSeverity,
  formatStatusLabel,
} from "../../components/reconciliation/humanFormatters";

function formatRunStatusSimple(run) {
  if (!run) return "—";
  if (run.status === "COMPLETED" && (run.mismatchedRecords || 0) === 0) return "All matched";
  if (run.status === "COMPLETED_WITH_DISCREPANCIES") {
    const n = Number(run.mismatchedRecords || 0);
    return `${n} ${n === 1 ? "issue" : "issues"} found`;
  }
  if (run.status === "DEGRADED") return "Check incomplete";
  if (run.status === "FAILED") return "Check failed";
  if (run.status === "RUNNING") return "Checking…";
  return run.status;
}

export default function FinancialReconciliation() {
  const { token, user } = useAuth();
  const [tab, setTab] = useState("issues");
  const [healthData, setHealthData] = useState(null);
  const [summaryData, setSummaryData] = useState(null);
  const [discrepancies, setDiscrepancies] = useState([]);
  const [runs, setRuns] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [banner, setBanner] = useState(null);
  const [triggering, setTriggering] = useState(false);

  const [filters, setFilters] = useState({ search: "", severity: "ALL", status: "ALL", page: 1, limit: 25 });
  const [selectedDisc, setSelectedDisc] = useState(null);
  const [previewData, setPreviewData] = useState(null);
  const [confirmRepairDisc, setConfirmRepairDisc] = useState(null);
  const [repairBusy, setRepairBusy] = useState(false);
  const [showTechJson, setShowTechJson] = useState(false);

  const canRepair = Boolean(user?.role === "admin" || user?.isReconciliationAdmin === true);

  const loadAll = useCallback(async () => {
    if (!token) {
      setLoading(false);
      setError("Sign in with an administrator or owner account to view this page.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [h, s, d, r, a] = await Promise.all([
        reconciliationApi.getHealth(token),
        reconciliationApi.getSummary(token).catch(() => null),
        reconciliationApi.getDiscrepancies(token, filters).catch(() => ({ discrepancies: [] })),
        reconciliationApi.getRuns(token, { page: 1, limit: 20 }).catch(() => ({ runs: [] })),
        reconciliationApi.getAuditLogs(token, { page: 1, limit: 30 }).catch(() => ({ logs: [] })),
      ]);
      setHealthData(h);
      setSummaryData(s);
      setDiscrepancies(d?.discrepancies || []);
      setRuns(r?.runs || []);
      setAuditLogs(a?.logs || []);
    } catch (err) {
      setError(err.message || "Failed to load sync status");
    } finally {
      setLoading(false);
    }
  }, [token, filters]);

  const refreshAuditLogs = useCallback(async () => {
    if (!token) return;
    try {
      const a = await reconciliationApi.getAuditLogs(token, { page: 1, limit: 30 });
      setAuditLogs(a?.logs || []);
    } catch { /* non-fatal */ }
  }, [token]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleRunNow(mode = "INCREMENTAL") {
    setTriggering(true);
    setBanner(null);
    try {
      await reconciliationApi.triggerRun(token, { mode });
      setBanner({ type: "success", text: "Started a fresh blockchain check. Updating results shortly…" });
      setTimeout(() => { loadAll(); }, 2000);
    } catch (err) {
      setBanner({ type: "error", text: err.message });
    } finally {
      setTriggering(false);
    }
  }

  async function handlePreview(disc) {
    setBanner(null);
    setShowTechJson(false);
    try {
      const p = await reconciliationApi.previewRepair(token, disc.discrepancyId);
      setPreviewData(p);
      refreshAuditLogs();
    } catch (err) {
      setBanner({ type: "error", text: err.message });
    }
  }

  async function handleRequestRepair(disc) {
    await handlePreview(disc);
    setConfirmRepairDisc(disc);
  }

  async function handleConfirmRepair() {
    if (!confirmRepairDisc) return;
    setRepairBusy(true);
    try {
      const res = await reconciliationApi.repairDiscrepancy(token, confirmRepairDisc.discrepancyId, {
        reason: "Approved via Real-Chain Financial Health Center",
      });
      setBanner({
        type: res.applied && res.verified ? "success" : "error",
        text: res.applied && res.verified
          ? "Website record updated and verified against the blockchain."
          : (res.reason || "Could not complete this update."),
      });
      setConfirmRepairDisc(null);
      setPreviewData(null);
      setShowTechJson(false);
      loadAll();
    } catch (err) {
      setBanner({ type: "error", text: err.message });
    } finally {
      setRepairBusy(false);
    }
  }

  async function handleExport(format) {
    try {
      await reconciliationApi.downloadExport(token, format, filters);
    } catch (err) {
      setBanner({ type: "error", text: err.message });
    }
  }

  return (
    <div className="container reveal" style={{ paddingTop: 24, paddingBottom: 48, maxWidth: 1080 }}>
      <div className="page-header" style={{ marginBottom: 22 }}>
        <div className="page-header-row" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 16 }}>
          <div>
            <h1>Real-Chain <span className="accent">Financial Health Center</span></h1>
            <p>Simple check showing whether your website records match the blockchain.</p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-secondary btn-sm" onClick={loadAll} disabled={loading}>
              <Icon name="refresh" size={14} /> Check Again
            </button>
            {canRepair && (
              <button className="btn btn-primary btn-sm" onClick={() => handleRunNow("INCREMENTAL")} disabled={triggering}>
                <Icon name="bolt" size={14} /> {triggering ? "Starting…" : "Run Check Now"}
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="banner banner-warn" style={{ marginBottom: 20 }}>
          <Icon name="alert" size={14} /> {error}
        </div>
      )}
      {banner && (
        <div
          style={{
            marginBottom: 20,
            padding: "12px 16px",
            borderRadius: 12,
            border: "1px solid #191A23",
            background: banner.type === "error" ? "#FECACA" : "var(--positivus-green, #B9FF66)",
            color: "#191A23",
            fontWeight: 600,
            fontSize: 13,
          }}
        >
          {banner.text}
        </div>
      )}

      <HealthOverview healthData={healthData} summaryData={summaryData} />

      <div style={{ display: "flex", gap: 8, marginBottom: 18, flexWrap: "wrap" }} role="tablist">
        {[
          { id: "issues", label: "Needs Attention" },
          { id: "history", label: "Check History" },
          { id: "advanced", label: "Advanced & Technical" },
        ].map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`btn btn-sm ${tab === t.id ? "btn-primary" : "btn-secondary"}`}
            onClick={() => {
              setTab(t.id);
              if (t.id === "advanced") refreshAuditLogs();
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "issues" && (
        <DiscrepancyTable
          rows={discrepancies}
          loading={loading}
          filters={filters}
          onFilterChange={(patch) => setFilters((prev) => ({ ...prev, ...patch }))}
          onViewDetails={(d) => { setShowTechJson(false); setSelectedDisc(d); }}
          onPreviewRepair={handlePreview}
          onRequestRepair={handleRequestRepair}
          onExportCsv={() => handleExport("csv")}
          onExportJson={() => handleExport("json")}
          canRepair={canRepair}
        />
      )}

      {tab === "history" && (
        <div className="card" style={{ background: "var(--bg-surface, #fff)", border: "1px solid #191A23", boxShadow: "0 4px 0 0 #191A23", borderRadius: 20, padding: 20, overflowX: "auto" }}>
          <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 12 }}>Recent Automatic &amp; Manual Checks</div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: "2px solid #191A23", textAlign: "left" }}>
                <th style={{ padding: "10px 8px" }}>Time</th>
                <th style={{ padding: "10px 8px" }}>Type</th>
                <th style={{ padding: "10px 8px" }}>Records Checked</th>
                <th style={{ padding: "10px 8px" }}>Result</th>
              </tr>
            </thead>
            <tbody>
              {runs.length === 0 ? (
                <tr><td colSpan={4} style={{ padding: 24, textAlign: "center", opacity: 0.65 }}>No checks recorded yet.</td></tr>
              ) : runs.map((r) => {
                const ok = r.status === "COMPLETED" && (r.mismatchedRecords || 0) === 0;
                return (
                  <tr key={r.runId} style={{ borderBottom: "1px solid #D6D6D6" }}>
                    <td style={{ padding: "10px 8px" }}>{r.startedAt ? new Date(r.startedAt).toLocaleString() : "—"}</td>
                    <td style={{ padding: "10px 8px" }}>{r.triggerType === "SCHEDULED" ? "Automatic" : r.triggerType === "STARTUP" ? "Startup" : "Manual"}</td>
                    <td style={{ padding: "10px 8px", fontWeight: 600 }}>{r.totalRecordsChecked ?? 0}</td>
                    <td style={{ padding: "10px 8px" }}>
                      <span
                        style={{
                          padding: "3px 10px",
                          borderRadius: 999,
                          fontSize: 12,
                          fontWeight: 700,
                          border: "1px solid #191A23",
                          background: ok ? "var(--positivus-green, #B9FF66)" : "#FFD27F",
                          color: "#191A23",
                        }}
                      >
                        {formatRunStatusSimple(r)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === "advanced" && (
        <div>
          <TechnicalMetricsStrip healthData={healthData} summaryData={summaryData} />
          <div style={{ marginBottom: 22 }}>
            <ReconciliationCharts summaryData={summaryData} />
          </div>
          <div className="card" style={{ background: "var(--bg-surface, #fff)", border: "1px solid #191A23", boxShadow: "0 4px 0 0 #191A23", borderRadius: 20, padding: 20, overflowX: "auto" }}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 12 }}>Audit Log (Read-Only Activity Trail)</div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: "2px solid #191A23", textAlign: "left" }}>
                  <th style={{ padding: "8px" }}>Timestamp</th>
                  <th style={{ padding: "8px" }}>Action</th>
                  <th style={{ padding: "8px" }}>Record</th>
                  <th style={{ padding: "8px" }}>User</th>
                  <th style={{ padding: "8px" }}>Mode</th>
                  <th style={{ padding: "8px" }}>Summary</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.length === 0 ? (
                  <tr><td colSpan={6} style={{ padding: 20, textAlign: "center", opacity: 0.6 }}>No audit log entries recorded yet.</td></tr>
                ) : auditLogs.map((a) => (
                  <tr key={a.auditId} style={{ borderBottom: "1px solid #D6D6D6" }}>
                    <td style={{ padding: "8px", fontSize: 12 }}>{new Date(a.timestamp).toLocaleString()}</td>
                    <td style={{ padding: "8px", fontWeight: 600 }}>{formatActionLabel(a.action)}</td>
                    <td style={{ padding: "8px", fontSize: 12 }}>{a.entityId}</td>
                    <td style={{ padding: "8px", fontSize: 12 }}>{a.actor}</td>
                    <td style={{ padding: "8px", fontSize: 12 }}>{a.dryRun ? "Preview only" : "Applied"}</td>
                    <td style={{ padding: "8px", fontSize: 12 }}>{a.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {selectedDisc && (() => {
        const entity = formatEntityLabel(selectedDisc);
        const detailRows = [
          { label: "Record", value: `${entity.title}${entity.subtitle ? ` (${entity.subtitle})` : ""}` },
          { label: "Issue", value: formatCategoryLabel(selectedDisc.category) },
          { label: "Importance", value: formatSimpleSeverity(selectedDisc.severity) },
          { label: "Status", value: formatStatusLabel(selectedDisc.status) },
          { label: "On Blockchain", value: formatHumanValue(selectedDisc.expectedValue, selectedDisc.unit, "chain") },
          { label: "On Website", value: formatHumanValue(selectedDisc.actualValue, selectedDisc.unit, "db") },
          { label: "Checked at Block", value: selectedDisc.blockNumber != null ? `#${selectedDisc.blockNumber}` : "—" },
          { label: "Last Checked", value: selectedDisc.lastDetectedAt ? new Date(selectedDisc.lastDetectedAt).toLocaleString() : "—" },
        ];
        return (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
            <div className="card" style={{ background: "#fff", color: "#191A23", border: "2px solid #191A23", borderRadius: 20, maxWidth: 620, width: "100%", padding: 24, maxHeight: "85vh", overflowY: "auto" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <h3 style={{ margin: 0 }}>Issue Summary</h3>
                <button className="btn btn-ghost btn-sm" onClick={() => { setShowTechJson(false); setSelectedDisc(null); }}>
                  <Icon name="close" size={16} />
                </button>
              </div>
              <div style={{ background: "#FFF8E1", border: "1px solid #191A23", borderRadius: 12, padding: 12, fontSize: 13, lineHeight: 1.45, marginBottom: 16 }}>
                {describeDiscrepancyPlain(selectedDisc)}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10, marginBottom: 16 }}>
                {detailRows.map((row) => (
                  <div key={row.label} style={{ background: "#F3F3F3", border: "1px solid #191A23", borderRadius: 10, padding: "10px 12px" }}>
                    <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.7, marginBottom: 2 }}>{row.label}</div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{row.value}</div>
                  </div>
                ))}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowTechJson((v) => !v)}>
                  {showTechJson ? "Hide Technical Details" : "Show Technical Details (JSON)"}
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => { setShowTechJson(false); setSelectedDisc(null); }}>
                  Close
                </button>
              </div>
              {showTechJson && (
                <pre style={{ background: "#F3F3F3", padding: 14, borderRadius: 12, fontSize: 11, overflowX: "auto", border: "1px solid #191A23", marginTop: 12 }}>
                  {JSON.stringify(selectedDisc, null, 2)}
                </pre>
              )}
            </div>
          </div>
        );
      })()}

      {(previewData || confirmRepairDisc) && (() => {
        const currentView = describeState(previewData?.originalValue, previewData?.policy, false);
        const proposedView = describeState(previewData?.proposedValue, previewData?.policy, true);
        return (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
            <div className="card" style={{ background: "#fff", color: "#191A23", border: "2px solid #191A23", borderRadius: 20, maxWidth: 640, width: "100%", padding: 24, maxHeight: "88vh", overflowY: "auto" }}>
              <h3 style={{ marginTop: 0, marginBottom: 6 }}>
                {confirmRepairDisc ? "Confirm Website Update" : "What Will Change"}
              </h3>
              <p style={{ fontSize: 13, opacity: 0.85, marginTop: 0, marginBottom: 16, lineHeight: 1.45 }}>
                Safe preview: This only updates what is shown on the website. Your blockchain property, wallet, and funds will not be touched.
              </p>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12, marginBottom: 14 }}>
                <div style={{ background: "#F3F3F3", padding: 14, borderRadius: 12, border: "1px solid #191A23" }}>
                  <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.4, opacity: 0.75, marginBottom: 4 }}>Right Now on Website</div>
                  <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>{currentView.headline}</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {currentView.rows.map((r) => (
                      <div key={r.label} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                        <span style={{ opacity: 0.72 }}>{r.label}</span>
                        <span style={{ fontWeight: 600, textAlign: "right" }}>{r.value}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div style={{ background: "#E8FFCC", padding: 14, borderRadius: 12, border: "1px solid #191A23" }}>
                  <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.4, opacity: 0.75, marginBottom: 4 }}>After Syncing From Blockchain</div>
                  <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>{proposedView.headline}</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {proposedView.rows.map((r) => (
                      <div key={r.label} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                        <span style={{ opacity: 0.78 }}>{r.label}</span>
                        <span style={{ fontWeight: 600, textAlign: "right" }}>{r.value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              {previewData?.blockNumber != null && (
                <div style={{ fontSize: 12, opacity: 0.75, marginBottom: 14 }}>
                  Verified against confirmed blockchain block <strong>#{previewData.blockNumber}</strong>
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowTechJson((v) => !v)}>
                  {showTechJson ? "Hide Technical Details" : "Show Technical Details (JSON)"}
                </button>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => { setShowTechJson(false); setPreviewData(null); setConfirmRepairDisc(null); }}
                  >
                    Close
                  </button>
                  {confirmRepairDisc && previewData?.repairable && (
                    <button className="btn btn-primary btn-sm" onClick={handleConfirmRepair} disabled={repairBusy}>
                      {repairBusy ? "Updating & Verifying…" : "Approve & Update Website"}
                    </button>
                  )}
                </div>
              </div>
              {showTechJson && (
                <pre style={{ background: "#F3F3F3", padding: 12, borderRadius: 10, fontSize: 11, overflowX: "auto", border: "1px solid #191A23", marginTop: 12 }}>
                  {JSON.stringify({
                    policy: previewData?.policy,
                    blockNumber: previewData?.blockNumber,
                    blockHash: previewData?.blockHash,
                    originalValue: previewData?.originalValue,
                    proposedValue: previewData?.proposedValue,
                  }, null, 2)}
                </pre>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}
