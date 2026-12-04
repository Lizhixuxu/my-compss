export type UsageAction = "usage.read" | "usage.export";

// Called only with a row joined on the current session, active member, tenant and application.
export function permitsUsage(
  row: { role: string; can_read: boolean | null; can_export: boolean | null } | undefined,
  action: UsageAction,
) {
  if (!row) return false;
  if (action === "usage.read") return row.role === "admin" || row.can_read === true;
  return action === "usage.export" && (row.role === "admin" || row.can_export === true);
}
