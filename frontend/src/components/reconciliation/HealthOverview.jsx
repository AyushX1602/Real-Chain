import React from "react";
import Icon from "../Icon";

function fmtDate(val) {
  if (!val) return "—";
  try { return new Date(val).toLocaleString(); }
  catch { return "—"; }
}

function fmtInterval(ms) {
  if (!ms) return "5 min";
  const mins = Math.round(ms / 60000);
  if (mins >= 1) return `${mins} min`;
  return `${Math.round(ms / 1000)} sec`;
}

function bannerContent(health, unresolved) {
  if (health === "HEALTHY") {
    return {
      bg: "var(--positivus-green, #B9FF66)",
      color: "#191A23",
      icon: "check",
      title: "Everything is in sync",
      subtitle: "All checked properties and rent records match the blockchain.",
    };
  }
  if (health === "WARNING" || health === "CRITICAL") {
    const count = Number(unresolved || 0);
    if (count > 0) {
      return {
        bg: health === "CRITICAL" ? "#FECACA" : "#FFD27F",
        color: health === "CRITICAL" ? "#991B1B" : "#191A23",
        icon: "alert",
        title: `${count} ${count === 1 ? "item needs" : "items need"} attention`,
        subtitle: "Some records on the blockchain are missing or outdated on the website. Your blockchain assets and funds are safe.",
      };
    }
    return {
      bg: "#FEF3C7",
      color: "#92400E",
      icon: "info",
      title: "Review needed",
      subtitle: "The latest check flagged something to review. No blockchain funds were touched.",
    };
  }
  if (health === "DEGRADED" || health === "UNAVAILABLE") {
    return {
      bg: "#E5E7EB",
      color: "#1F2937",
      icon: "info",
      title: "Checking paused",
      subtitle: "We couldn't complete the latest check right now. No balances were changed.",
    };
  }
  return {
    bg: "var(--bg-elevated, #F3F3F3)",
    color: "var(--positivus-black, #191A23)",
    icon: "clock",
    title: "Setting up your first check…",
    subtitle: "We'll compare your website records with the blockchain shortly.",
  };
}

export default function HealthOverview({ healthData, summaryData }) {
  const unresolved = summaryData?.unresolvedDiscrepancies ?? healthData?.unresolvedDiscrepancies ?? 0;
  const repaired = summaryData?.repairedRecords ?? 0;
  const consistency = summaryData?.consistencyPercent ?? healthData?.consistencyPercent;
  const banner = bannerContent(healthData?.health, unresolved);

  const isPerfect = consistency === 100 && Number(unresolved) === 0;

  const cards = [
    {
      label: "Records Checked",
      value: summaryData?.totalRecordsChecked ?? 0,
      sub: "Verified against blockchain",
      accent: false,
    },
    {
      label: "In Sync",
      value: summaryData?.matchedRecords ?? 0,
      sub: consistency != null ? `${Number(consistency).toFixed(0)}% match` : "Waiting for check",
      accent: isPerfect,
    },
    {
      label: "Needs Attention",
      value: unresolved,
      sub: repaired > 0 ? `${repaired} fixed so far` : (Number(unresolved) > 0 ? "Website needs update" : "All caught up"),
      accent: false,
      warn: Number(unresolved) > 0,
    },
  ];

  return (
    <section aria-label="Financial Overview" style={{ marginBottom: 24 }}>
      <div
        className="card"
        style={{
          background: banner.bg,
          color: banner.color,
          border: "1px solid #191A23",
          boxShadow: "0 5px 0 0 #191A23",
          borderRadius: 20,
          padding: "20px 24px",
          marginBottom: 18,
          display: "flex",
          alignItems: "flex-start",
          gap: 14,
        }}
      >
        <div style={{ marginTop: 2, flexShrink: 0 }}>
          <Icon name={banner.icon} size={24} />
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 20, lineHeight: 1.2, marginBottom: 4 }}>
            {banner.title}
          </div>
          <div style={{ fontSize: 14, opacity: 0.92, lineHeight: 1.45, marginBottom: 8 }}>
            {banner.subtitle}
          </div>
          <div style={{ fontSize: 12, opacity: 0.78 }}>
            Last checked: {fmtDate(healthData?.lastSuccessfulRun?.completedAt)} · Checks automatically every {fmtInterval(healthData?.config?.intervalMs)}
          </div>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 14 }}>
        {cards.map((k) => (
          <div
            key={k.label}
            className="card"
            style={{
              background: k.accent
                ? "var(--positivus-green, #B9FF66)"
                : k.warn
                  ? "#FFF8E1"
                  : "var(--bg-surface, #fff)",
              border: "1px solid var(--border, #191A23)",
              boxShadow: "0 3px 0 0 #191A23",
              borderRadius: 16,
              padding: "18px 20px",
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 600, opacity: 0.75, marginBottom: 6 }}>{k.label}</div>
            <div style={{ fontSize: 32, fontWeight: 700, lineHeight: 1.1 }}>{k.value}</div>
            <div style={{ fontSize: 12, opacity: 0.72, marginTop: 6 }}>{k.sub}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function TechnicalMetricsStrip({ healthData, summaryData }) {
  const consistency = summaryData?.consistencyPercent ?? healthData?.consistencyPercent;
  const consistencyLabel = consistency === null || consistency === undefined
    ? "Unverified"
    : `${Number(consistency).toFixed(2)}%`;

  const items = [
    { label: "Data Consistency %", value: consistencyLabel, sub: "Verified records only" },
    { label: "Unverified / Skipped", value: `${summaryData?.unverifiedRecords ?? 0} / ${summaryData?.skippedRecords ?? 0}`, sub: "Excluded from consistency %" },
    { label: "Indexer Lag", value: healthData?.indexerLagBlocks != null ? `${healthData.indexerLagBlocks} blks` : "—", sub: `Confirmations: ${healthData?.config?.confirmations ?? "—"}` },
    { label: "Target Block", value: healthData?.latestRun?.targetBlockNumber ?? "—", sub: `Chain ID: ${healthData?.latestRun?.chainId ?? "—"}` },
    { label: "Auto-Repair", value: healthData?.config?.autoRepair ? "ENABLED" : "DISABLED (Safe)", sub: "Requires admin approval" },
    { label: "Next Scheduled", value: fmtDate(healthData?.schedule?.nextRunAt), sub: `Interval: ${fmtInterval(healthData?.config?.intervalMs)}` },
  ];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12, marginBottom: 20 }}>
      {items.map((item) => (
        <div
          key={item.label}
          className="card"
          style={{
            background: "var(--bg-surface, #fff)",
            border: "1px solid var(--border, #191A23)",
            boxShadow: "0 3px 0 0 #191A23",
            borderRadius: 14,
            padding: "14px 16px",
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.68, textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 4 }}>
            {item.label}
          </div>
          <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.2 }}>{item.value}</div>
          <div style={{ fontSize: 11, opacity: 0.68, marginTop: 4 }}>{item.sub}</div>
        </div>
      ))}
    </div>
  );
}
