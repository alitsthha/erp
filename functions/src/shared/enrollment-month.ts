import NepaliDate from "nepali-date-converter";

export interface MonthlyEnrollment {
  status?: unknown;
  enrollmentDate?: unknown;
  enrollmentMonthBS?: unknown;
  enrolledMonthsBS?: unknown;
  legacyActiveThroughMonthBS?: unknown;
}

const isMonth = (value: unknown): value is string => typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

/** Use Nepal's civil date even when Functions runs in UTC. */
export function nepaliMonthAt(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kathmandu", year: "numeric", month: "numeric", day: "numeric",
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((item) => item.type === type)!.value);
  const date = new NepaliDate(new Date(part("year"), part("month") - 1, part("day"), 12));
  return `${date.getYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function startMonth(enrollment: MonthlyEnrollment): string {
  if (typeof enrollment.enrollmentDate !== "string") return "";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(enrollment.enrollmentDate);
  if (!match) return "";
  const [, year, month, day] = match;
  if (Number(year) >= 2070) return isMonth(`${year}-${month}`) ? `${year}-${month}` : "";
  try {
    const date = new NepaliDate(new Date(Number(year), Number(month) - 1, Number(day), 12));
    return `${date.getYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  } catch { return ""; }
}

export function enrollmentMonth(enrollment: MonthlyEnrollment): string {
  return isMonth(enrollment.enrollmentMonthBS) ? enrollment.enrollmentMonthBS : startMonth(enrollment);
}

export function enrollmentStatusForMonth(enrollment: MonthlyEnrollment, month: string): "Active" | "Inactive" {
  return enrollment.status === "Active" && enrollmentMonth(enrollment) === month ? "Active" : "Inactive";
}

/** Freeze legacy coverage before adopting explicit monthly renewals. */
export function enrollmentHistory(enrollment: MonthlyEnrollment, currentMonth: string) {
  const months = new Set(Array.isArray(enrollment.enrolledMonthsBS) ? enrollment.enrolledMonthsBS.filter(isMonth) : []);
  const previous = enrollmentMonth(enrollment);
  if (previous && enrollment.status === "Active") months.add(previous);
  let legacyThrough = isMonth(enrollment.legacyActiveThroughMonthBS) ? enrollment.legacyActiveThroughMonthBS : "";
  if (!Array.isArray(enrollment.enrolledMonthsBS) && enrollment.status === "Active" && previous < currentMonth) {
    const [year, month] = currentMonth.split("-").map(Number);
    legacyThrough = `${month === 1 ? year - 1 : year}-${String(month === 1 ? 12 : month - 1).padStart(2, "0")}`;
  }
  return { enrolledMonthsBS: [...months].sort(), legacyActiveThroughMonthBS: legacyThrough };
}

export function renewEnrollment(enrollment: MonthlyEnrollment, currentMonth: string) {
  const history = enrollmentHistory(enrollment, currentMonth);
  return {
    ...history,
    enrollmentMonthBS: currentMonth,
    enrolledMonthsBS: [...new Set([...history.enrolledMonthsBS, currentMonth])].sort(),
    status: "Active" as const,
  };
}

export function hasEnrollmentBillingHistory(enrollment: MonthlyEnrollment): boolean {
  return enrollment.status === "Active" || Boolean(enrollment.legacyActiveThroughMonthBS)
    || (Array.isArray(enrollment.enrolledMonthsBS) && enrollment.enrolledMonthsBS.length > 0);
}

/** Expiration ends participation, not the ability to invoice previously earned fees. */
export function isEnrollmentBillableInMonth(enrollment: MonthlyEnrollment, month: string, currentMonth = nepaliMonthAt()): boolean {
  if (!Array.isArray(enrollment.enrolledMonthsBS)) {
    return enrollment.status === "Active" && (month < currentMonth || month === enrollmentMonth(enrollment));
  }
  if (enrollment.enrolledMonthsBS.includes(month)) return true;
  const start = startMonth(enrollment);
  return Boolean(start && month >= start && isMonth(enrollment.legacyActiveThroughMonthBS) && month <= enrollment.legacyActiveThroughMonthBS);
}
