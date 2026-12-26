import React, { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../context/AuthContext";
import { reconciliationApi } from "../../services/reconciliationApi";
import { useToast } from "../Toast";
import Icon from "../Icon";

function formatRelativeTime(iso) {
  if (!iso) return "";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "Auto-checked just now";
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "Auto-checked just now";
  if (mins === 1) return "Auto-checked 1 min ago";
  if (mins < 60) return `Auto-checked ${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  return hrs === 1 ? "Auto-checked 1 hr ago" : `Auto-checked ${hrs} hrs ago`;
}

function resolveBadge(data) {
  if (!data) return null;
  const unresolved = Number(data.unresolvedDiscrepancies || 0);
  const consistency = data.consistencyPercent;
  const checkedAt = data.lastSuccessfulRun?.completedAt || data.latestRun?.completedAt;

  if (data.health === "HEALTHY" && consistency === 100 && unresolved === 0) {
    return {
      bg: "var(--positivus-green, #B9FF66)",
      color: "#191A23",
      icon: "check",
      label: "Blockchain Verified · 100% Synced",
      sub: formatRelativeTime(checkedAt),
    };
  }
  if (unresolved > 0 || data.health === "WARNING" || data.health === "CRITICAL") {
    const mins = Math.max(1, Math.round((data.config?.intervalMs || 300000) / 60000));
    return {
      bg: "#FFD27F",
      color: "#191A23",
      icon: "refresh",
      label: "Syncing with Blockchain…",
      sub: `Auto-checking every ${mins} min`,
    };
  }
  return {
    bg: "var(--bg-elevated, #F3F3F3)",
    color: "#191A23",
    icon: "clock",
    label: "Verification Pending",
    sub: checkedAt ? formatRelativeTime(checkedAt) : "Checking shortly",
  };
}

export default function BlockchainVerifiedBadge() {
  const { token } = useAuth();
  const { toast } = useToast();
  const [healthData, setHealthData] = useState(null);
  const [syncing, setSyncing] = useState(false);

  const fetchHealth = useCallback(async () => {
    if (!token) {
      setHealthData(null);
      return;
    }
    try {
      const res = await reconciliationApi.getHealth(token);
      setHealthData(res);
    } catch {
      setHealthData(null);
    }
  }, [token]);

  useEffect(() => {
    fetchHealth();
    const timer = setInterval(fetchHealth, 60_000);
    return () => clearInterval(timer);
  }, [fetchHealth]);

  async function handleSync() {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await reconciliationApi.syncNow(token);
      await fetchHealth();
      if (res?.repaired > 0) {
        toast.success("Sync complete", {
          msg: `${res.repaired} ${res.repaired === 1 ? "record" : "records"} updated from blockchain.`,
        });
      } else if (res?.synced) {
        toast.success("Blockchain verified", {
          msg: "All records match the blockchain.",
        });
      } else {
        toast.info("Check complete", {
          msg: "Some items are still being verified. Try again shortly.",
        });
      }
    } catch (err) {
      const msg = err?.message || "Please try again in a moment.";
      if (err?.status === 409) {
        toast.info("Sync in progress", { msg });
      } else {
        toast.error("Sync failed", { msg });
      }
    } finally {
      setSyncing(false);
    }
  }

  const resolved = resolveBadge(healthData);
  if (!resolved) return null;

  const isVerified = resolved.icon === "check";
  const badge = syncing
    ? { ...resolved, icon: "refresh", label: "Syncing…", sub: "Updating…" }
    : isVerified
      ? resolved
      : { ...resolved, sub: "Click to sync now" };

  return (
    <div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
      <span
        role="button"
        tabIndex={0}
        onClick={handleSync}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") handleSync(); }}
        title={isVerified ? "Click to re-check with the blockchain" : "Click to sync with the blockchain"}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          padding: "5px 12px",
          borderRadius: 999,
          border: "1px solid #191A23",
          background: badge.bg,
          color: badge.color,
          fontSize: 12,
          fontWeight: 700,
          lineHeight: 1.2,
          whiteSpace: "nowrap",
          cursor: syncing ? "progress" : "pointer",
          opacity: syncing ? 0.85 : 1,
        }}
      >
        <Icon name={badge.icon} size={13} className={syncing ? "spin" : ""} />
        {badge.label}
      </span>
      {badge.sub && (
        <span
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: "50%",
            transform: "translateX(-50%)",
            fontSize: 11,
            opacity: 0.68,
            whiteSpace: "nowrap",
            pointerEvents: "none",
          }}
        >
          {badge.sub}
        </span>
      )}
    </div>
  );
}
