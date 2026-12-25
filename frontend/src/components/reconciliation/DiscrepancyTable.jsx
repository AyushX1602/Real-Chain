import React from "react";
import Icon from "../Icon";
import {
  describeProblemOneLiner,
  formatEntityLabel,
  formatHumanValue,
  formatSimpleSeverity,
  formatStatusLabel,
} from "./humanFormatters";

function sevBadge(sev, status) {
  if (status === "RESOLVED" || status === "VERIFIED") {
    return (
      <span style={{ padding: "3px 10px", borderRadius: 999, fontSize: 11, fontWeight: 700, border: "1px solid #191A23", background: "var(--positivus-green, #B9FF66)", color: "#191A23" }}>
        {formatStatusLabel(status)}
      </span>
    );
  }
  const map = {
    CRITICAL: { bg: "#FECACA", color: "#991B1B" },
    HIGH: { bg: "#FED7AA", color: "#9A3412" },
    WARNING: { bg: "#FEF08A", color: "#854D0E" },
    INFO: { bg: "#E0F2FE", color: "#075985" },
  };
  const s = map[sev] || { bg: "#F3F3F3", color: "#191A23" };
  return (
    <span style={{ padding: "3px 10px", borderRadius: 999, fontSize: 11, fontWeight: 700, border: "1px solid #191A23", background: s.bg, color: s.color }}>
      {formatSimpleSeverity(sev)}
    </span>
  );
}

function fmtShortTime(val) {
  if (!val) return "";
  try { return new Date(val).toLocaleString(); }
  catch { return ""; }
}

export default function DiscrepancyTable({
  rows = [],
  loading = false,
  filters,
  onFilterChange,
  onViewDetails,
  onPreviewRepair,
  onRequestRepair,
  onExportCsv,
  onExportJson,
  canRepair = false,
}) {
  return (
    <div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 10,
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 16,
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, flex: 1 }}>
          <input
            type="text"
            placeholder="Search by property or wallet…"
            value={filters.search}
            onChange={(e) => onFilterChange({ search: e.target.value, page: 1 })}
            style={{
              minWidth: 230,
              padding: "9px 13px",
              borderRadius: 12,
              border: "1px solid #191A23",
              fontSize: 13,
              background: "#fff",
            }}
          />
          <select
            value={filters.status}
            onChange={(e) => onFilterChange({ status: e.target.value, page: 1 })}
            style={{
              padding: "9px 12px",
              borderRadius: 12,
              border: "1px solid #191A23",
              fontSize: 13,
              background: "#fff",
            }}
          >
            <option value="ALL">All items</option>
            <option value="DETECTED">Needs Attention</option>
            <option value="RESOLVED">Resolved</option>
          </select>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="btn btn-secondary btn-sm" onClick={onExportCsv}>
            <Icon name="download" size={13} /> Export CSV
          </button>
          <button className="btn btn-secondary btn-sm" onClick={onExportJson}>
            <Icon name="download" size={13} /> Export JSON
          </button>
        </div>
      </div>

      {loading ? (
        <div
          className="card"
          style={{
            border: "1px solid #191A23",
            borderRadius: 18,
            padding: 36,
            textAlign: "center",
            fontSize: 14,
            opacity: 0.75,
          }}
        >
          Checking website records against the blockchain…
        </div>
      ) : rows.length === 0 ? (
        <div
          className="card"
          style={{
            border: "1px solid #191A23",
            boxShadow: "0 3px 0 0 #191A23",
            borderRadius: 18,
            padding: 36,
            textAlign: "center",
            background: "var(--bg-surface, #fff)",
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>No issues found</div>
          <div style={{ fontSize: 13, opacity: 0.72 }}>
            Everything matching this filter looks clean and up to date.
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {rows.map((d) => {
            const entity = formatEntityLabel(d);
            const oneLiner = describeProblemOneLiner(d);
            const chainVal = formatHumanValue(d.expectedValue, d.unit, "chain");
            const dbVal = formatHumanValue(d.actualValue, d.unit, "db");
            const checkedAt = fmtShortTime(d.lastDetectedAt);

            return (
              <div
                key={d.discrepancyId}
                className="card"
                style={{
                  background: "var(--bg-surface, #fff)",
                  border: "1px solid #191A23",
                  boxShadow: "0 4px 0 0 #191A23",
                  borderRadius: 18,
                  padding: "18px 22px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 16,
                }}
              >
                <div style={{ flex: "1 1 360px", minWidth: 240 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 6 }}>
                    <span style={{ fontWeight: 700, fontSize: 17 }}>{entity.title}</span>
                    {sevBadge(d.severity, d.status)}
                    {checkedAt && (
                      <span style={{ fontSize: 12, opacity: 0.6 }}>Last checked {checkedAt}</span>
                    )}
                  </div>

                  <div style={{ fontSize: 14, lineHeight: 1.45, marginBottom: 10, color: "#191A23" }}>
                    {oneLiner}
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
                    <span
                      style={{
                        padding: "4px 10px",
                        borderRadius: 999,
                        background: "#E8FFCC",
                        border: "1px solid #191A23",
                        fontWeight: 600,
                      }}
                    >
                      Blockchain: {chainVal}
                    </span>
                    <span style={{ opacity: 0.6, fontWeight: 700 }}>→</span>
                    <span
                      style={{
                        padding: "4px 10px",
                        borderRadius: 999,
                        background: "#F3F3F3",
                        border: "1px solid #191A23",
                        fontWeight: 600,
                      }}
                    >
                      Website: {dbVal}
                    </span>
                  </div>
                </div>

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <button className="btn btn-primary btn-sm" onClick={() => onPreviewRepair(d)}>
                    See What Will Change
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => onViewDetails(d)}>
                    Details
                  </button>
                  {d.repairable && d.status !== "RESOLVED" && canRepair && (
                    <button className="btn btn-secondary btn-sm" onClick={() => onRequestRepair(d)}>
                      Fix on Website
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
