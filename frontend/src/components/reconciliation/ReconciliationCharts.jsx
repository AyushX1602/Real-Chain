import React from "react";

function BarSeries({ title, subtitle, items, valueKey, color = "#B9FF66", unit = "" }) {
  const maxVal = Math.max(1, ...items.map((i) => Number(i[valueKey] || 0)));
  return (
    <div
      className="card"
      style={{
        background: "var(--bg-surface, #fff)",
        border: "1px solid var(--border, #191A23)",
        boxShadow: "0 3px 0 0 #191A23",
        borderRadius: 16,
        padding: 18,
      }}
    >
      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 2 }}>{title}</div>
      {subtitle && <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 14 }}>{subtitle}</div>}
      {items.length === 0 ? (
        <div style={{ fontSize: 13, opacity: 0.6, padding: "24px 0", textAlign: "center" }}>No recorded data yet</div>
      ) : (
        <div style={{ display: "flex", alignItems: "flex-end", gap: 6, height: 120, paddingTop: 8 }}>
          {items.map((item, idx) => {
            const val = Number(item[valueKey] || 0);
            const pct = Math.max(4, Math.round((val / maxVal) * 100));
            return (
              <div
                key={item.key || idx}
                title={`${item.label}: ${val}${unit}`}
                style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4, minWidth: 8 }}
              >
                <div
                  style={{
                    width: "100%",
                    height: `${pct}%`,
                    background: color,
                    border: "1px solid #191A23",
                    borderRadius: "6px 6px 2px 2px",
                  }}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function ReconciliationCharts({ summaryData }) {
  const runs = Array.isArray(summaryData?.recentRuns) ? summaryData.recentRuns : [];
  const byCategory = Array.isArray(summaryData?.byCategory) ? summaryData.byCategory : [];

  const discOverTime = runs.map((r) => ({
    key: r.runId,
    label: r.runId,
    value: r.mismatchedRecords || 0,
  }));

  const durationSeries = runs.map((r) => ({
    key: r.runId,
    label: r.runId,
    value: r.durationMs || 0,
  }));

  const lagSeries = runs.map((r) => ({
    key: r.runId,
    label: r.runId,
    value: r.indexerLagBlocks || 0,
  }));

  const resolutionRate = summaryData?.resolutionRate;

  return (
    <section aria-label="Reconciliation Analytics" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 16 }}>
      <BarSeries
        title="Discrepancies Over Time"
        subtitle="Mismatched records per recent reconciliation run"
        items={discOverTime}
        valueKey="value"
        color="#FFD27F"
      />
      <BarSeries
        title="Reconciliation Duration"
        subtitle="Execution time (ms) across recent runs"
        items={durationSeries}
        valueKey="value"
        color="#B9FF66"
        unit=" ms"
      />
      <BarSeries
        title="Indexer Synchronization Lag"
        subtitle="Blocks behind target confirmation block"
        items={lagSeries}
        valueKey="value"
        color="#93C5FD"
        unit=" blks"
      />
      <div
        className="card"
        style={{
          background: "var(--bg-surface, #fff)",
          border: "1px solid var(--border, #191A23)",
          boxShadow: "0 3px 0 0 #191A23",
          borderRadius: 16,
          padding: 18,
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 2 }}>Discrepancies by Category</div>
        <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 12 }}>
          Resolution rate: {resolutionRate != null ? `${resolutionRate}%` : "N/A"}
        </div>
        {byCategory.length === 0 ? (
          <div style={{ fontSize: 13, opacity: 0.6, padding: "20px 0", textAlign: "center" }}>No discrepancies recorded</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {byCategory.slice(0, 6).map((c) => {
              const total = Math.max(1, summaryData?.totalDiscrepancies || 1);
              const pct = Math.round((c.count / total) * 100);
              return (
                <div key={c.category}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 2 }}>
                    <span style={{ fontWeight: 600 }}>{c.category.replace(/_/g, " ")}</span>
                    <span>{c.count} ({pct}%)</span>
                  </div>
                  <div style={{ height: 8, background: "#F3F3F3", borderRadius: 999, overflow: "hidden", border: "1px solid #191A23" }}>
                    <div style={{ width: `${pct}%`, height: "100%", background: "#B9FF66" }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
