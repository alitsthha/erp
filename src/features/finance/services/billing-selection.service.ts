import type { StudentFeeLine, StudentFeeSummary } from "./fee-calculation.service";

export interface ActivityBillingSelection {
  included: boolean;
  months: string[];
  attendanceDates: string[];
  /** Optional total override. Undefined keeps automatic calculation enabled. */
  manualAmount?: number | "";
}
export type BillingSelection = Record<string, ActivityBillingSelection>;

export function hasUnbilledCharges(line: StudentFeeLine): boolean {
  return Boolean((line.countedMonthly ? line.billedMonths : line.attendanceDates)?.length);
}

export function automaticBillingAmount(line: StudentFeeLine, chosen?: ActivityBillingSelection): number {
  if (!chosen?.included) return 0;
  const count = new Set(line.countedMonthly ? chosen.months : chosen.attendanceDates).size;
  return Math.round(count * (line.countedMonthly ? line.monthlyFee : line.sessionFee) * 100) / 100;
}

function validManualAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
    && Math.round(value * 100) > 0 && Number.isSafeInteger(Math.round(value * 100));
}

export function manualBillingError(summary: StudentFeeSummary, selection?: BillingSelection): string {
  for (const line of summary.lines) {
    const chosen = selection?.[line.enrollmentId];
    if (!chosen?.included || chosen.manualAmount === undefined) continue;
    const events = line.countedMonthly ? chosen.months : chosen.attendanceDates;
    if (events.length && !validManualAmount(chosen.manualAmount)) {
      return `Enter a total greater than zero for ${line.activityName}, or use its calculated amount.`;
    }
  }
  return "";
}

export function defaultBillingSelection(summary: StudentFeeSummary): BillingSelection {
  return Object.fromEntries(summary.lines.map((line) => [line.enrollmentId, {
    included: hasUnbilledCharges(line),
    months: [...(line.billedMonths ?? [])],
    attendanceDates: [...(line.attendanceDates ?? [])],
  }]));
}

/** Re-validate selected fee events against fresh data at generation time.
 * Unselected events remain available for a later invoice.
 */
export function applyBillingSelection(summary: StudentFeeSummary, selection?: BillingSelection): StudentFeeSummary {
  if (!selection) return summary;
  const stale = () => { throw new Error("Selected charges have changed or were already billed. Calculate the bill again before generating it."); };
  for (const [id, value] of Object.entries(selection)) {
    if (value.included && !summary.lines.some((line) => line.enrollmentId === id)) stale();
  }
  const lines = summary.lines.map((line) => {
    const chosen = selection[line.enrollmentId];
    const months = chosen?.included && line.countedMonthly ? [...new Set(chosen.months)].sort() : [];
    const dates = chosen?.included && !line.countedMonthly ? [...new Set(chosen.attendanceDates)].sort() : [];
    if (months.some((month) => !line.billedMonths?.includes(month)) || dates.some((date) => !line.attendanceDates?.includes(date))) stale();
    const manual = chosen?.included && chosen.manualAmount !== undefined && Boolean(months.length || dates.length);
    const manualAmount = manual && validManualAmount(chosen.manualAmount)
      ? Math.round(chosen.manualAmount * 100) / 100 : 0;
    const amount = manual ? manualAmount : automaticBillingAmount(line, chosen);
    const monthlyFeeAmount = line.countedMonthly ? amount : 0;
    const sessionAmount = line.countedMonthly ? 0 : amount;
    return {
      ...line,
      manualAmount: manual ? manualAmount : undefined,
      billedMonths: months,
      attendanceDates: dates,
      attendanceIds: dates.map((date) => line.attendanceIds![line.attendanceDates!.indexOf(date)]),
      attendedSessions: dates.length,
      advanceAttendanceDates: dates.filter((date) => line.advanceAttendanceDates?.includes(date)),
      advanceSessions: dates.filter((date) => line.advanceAttendanceDates?.includes(date)).length,
      monthlyFeeApplied: monthlyFeeAmount > 0,
      monthlyFeeAmount,
      sessionAmount,
      monthlyFeeNote: manual ? "Total entered manually for this invoice." : months.length ? `Selected monthly fees for ${months.join(", ")}.` : "No monthly fees selected.",
      calculatedAmount: Math.round((monthlyFeeAmount + sessionAmount) * 100) / 100,
    };
  });
  const monthlyFeeTotal = Math.round(lines.reduce((sum, line) => sum + line.monthlyFeeAmount, 0) * 100) / 100;
  const sessionFeeTotal = Math.round(lines.reduce((sum, line) => sum + line.sessionAmount, 0) * 100) / 100;
  return { ...summary, lines, monthlyFeeTotal, sessionFeeTotal, totalAmount: Math.round((monthlyFeeTotal + sessionFeeTotal) * 100) / 100 };
}
