import { getKathmanduToday, isValidBSDate, normalizeEnrollmentDate } from "@/utils/calendar-date";
import type { Enrollment } from "../types/enrollment.types";
import { enrollmentMonth, isEnrollmentBillableInMonth } from "../../../../functions/src/shared/enrollment-month";

export { enrollmentStatusForMonth, hasEnrollmentBillingHistory, isEnrollmentBillableInMonth } from "../../../../functions/src/shared/enrollment-month";

/** Past-month attendance follows recorded participation, even after expiry or renewal. */
export function isEnrollmentActiveOn(enrollment: Enrollment, dateBS: string, todayBS = getKathmanduToday().bs) {
  if (!isValidBSDate(dateBS)) return false;
  const start = normalizeEnrollmentDate(enrollment.enrollmentDate);
  if (start && start > dateBS) return false;
  const month = dateBS.slice(0, 7);
  const currentMonth = todayBS.slice(0, 7);
  if (month < currentMonth && Array.isArray(enrollment.enrolledMonthsBS)) {
    return isEnrollmentBillableInMonth(enrollment, month, currentMonth);
  }
  return (!enrollment.status || enrollment.status === "Active") && enrollmentMonth(enrollment) === month;
}
