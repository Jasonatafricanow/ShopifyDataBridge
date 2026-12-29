import { assertValidMigrationId } from "@/lib/security";
import { getRelatedStageSessionIds } from "./progress";
import { getImportSession } from "./tradingweb-client";

export interface ValidationCategory {
  status: "pass" | "warning" | "fail";
  count: number;
  details: string[];
}

export interface ValidationResult {
  overall: "pass" | "warning" | "fail";
  details: Record<string, ValidationCategory>;
  summary: {
    products: number;
    variants: number;
    customers: number;
    orders: number;
    order_items: number;
    inventory: number;
  };
}

function mappingCount(
  mappings: Array<{ source_type: string; count: number }>,
  sourceType: string,
): number {
  return mappings
    .filter((entry) => entry.source_type === sourceType)
    .reduce((sum, entry) => sum + entry.count, 0);
}

export async function validateMigration(
  migrationId?: string,
  migrationIds?: string[],
): Promise<ValidationResult> {
  const candidateIds: string[] = [];
  if (migrationId) {
    candidateIds.push(assertValidMigrationId(migrationId));
  }
  if (Array.isArray(migrationIds)) {
    for (const id of migrationIds) {
      if (typeof id === "string" && id.trim()) {
        candidateIds.push(assertValidMigrationId(id.trim()));
      }
    }
  }
  if (candidateIds.length === 0) {
    throw new Error("migration_id is required for TradingWEB reconciliation");
  }
  for (const id of [...candidateIds]) {
    for (const related of getRelatedStageSessionIds(id)) {
      candidateIds.push(related);
    }
  }
  const uniqueIds = Array.from(new Set(candidateIds));

  const sessions = await Promise.all(
    uniqueIds.map((id) => getImportSession(id)),
  );
  const primarySession = sessions[0];
  if (!primarySession?.reconciliation) {
    throw new Error("TradingWEB did not return reconciliation data");
  }
  for (const s of sessions) {
    if (!s.reconciliation) {
      throw new Error("TradingWEB did not return reconciliation data");
    }
  }

  // Deduplicate sessions if multiple aliases resolved to the same session_id
  const distinctSessions = Array.from(
    new Map(sessions.map((s) => [s.session_id, s])).values(),
  );
  const latestSession = distinctSessions.reduce((best, cur) =>
    new Date(cur.started_at).getTime() >= new Date(best.started_at).getTime()
      ? cur
      : best,
  );
  const reconciliation = latestSession.reconciliation!;

  const allJobs = distinctSessions.flatMap((s) => s.jobs);
  const mappings = reconciliation.mappings ?? [];
  const totalReconciliationErrors = distinctSessions.reduce(
    (sum, s) => sum + (s.reconciliation?.total_errors ?? 0),
    0,
  );
  const jobFailures = allJobs.reduce(
    (sum, job) => sum + (job.failed_rows ?? 0),
    0,
  );
  const hasErrors =
    totalReconciliationErrors > 0
    || jobFailures > 0
    || distinctSessions.some((s) => s.status === "failed");

  const details: Record<string, ValidationCategory> = {
    receiver_jobs: {
      status: hasErrors ? "fail" : "pass",
      count: allJobs.length,
      details: allJobs.map(
        (job) =>
          `${job.job_type}: ${job.success_rows}/${job.total_rows} succeeded, ${job.failed_rows} failed`,
      ),
    },
    source_mappings: {
      status: mappings.length > 0 ? "pass" : "warning",
      count: mappings.reduce((sum, entry) => sum + entry.count, 0),
      details: mappings.map(
        (entry) =>
          `${entry.source_type} -> ${entry.local_table}: ${entry.count}`,
      ),
    },
    order_reconciliation: {
      status:
        reconciliation.order_totals.currency_count > 1 ? "warning" : "pass",
      count: reconciliation.order_totals.count,
      details: [
        `orders: ${reconciliation.order_totals.count}`,
        `total: ${reconciliation.order_totals.total_amount}`,
        `paid: ${reconciliation.order_totals.paid_amount}`,
        `currency: ${reconciliation.order_totals.currency ?? "n/a"}`,
      ],
    },
  };

  const hasWarning = Object.values(details).some(
    (entry) => entry.status === "warning",
  );
  return {
    overall: hasErrors ? "fail" : hasWarning ? "warning" : "pass",
    details,
    summary: {
      products: mappingCount(mappings, "product"),
      variants: mappingCount(mappings, "variant"),
      customers: mappingCount(mappings, "customer"),
      orders: mappingCount(mappings, "order"),
      order_items: mappingCount(mappings, "order_item"),
      inventory: mappingCount(mappings, "variant"),
    },
  };
}
