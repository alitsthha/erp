import { normalizeEnrollmentDate } from "@/utils/calendar-date";
import type { Enrollment } from "../types/enrollment.types";
import { enrollmentMonth } from "../../../../functions/src/shared/enrollment-month";

export { enrollmentStatusForMonth, hasEnrollmentBillingHistory, isEnrollmentBillableInMonth } from "../../../../functions/src/shared/enrollment-month";

/** A previous month's enrollment never carries into the selected BS month. */
export function isEnrollmentActiveOn(enrollment: Enrollment, dateBS: string) {
  if (enrollment.status && enrollment.status !== "Active") return false;
  const start = normalizeEnrollmentDate(enrollment.enrollmentDate);
  return Boolean(dateBS && enrollmentMonth(enrollment) === dateBS.slice(0, 7) && (!start || start <= dateBS));
}
