import {
  addDoc,
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from "firebase/firestore";

import { db } from "@/firebase/config";
import type { Activity } from "@/features/activities/types/activity.types";
import { generateEnrollmentCode } from "@/features/enrollments/services/enrollment-code.service";
import { getKathmanduToday } from "@/utils/calendar-date";
import { enrollmentHistory, renewEnrollment } from "../../../../functions/src/shared/enrollment-month";

/** Prefix of the placeholder enrollment id given to students added from the picker. */
export const MANUAL_ENROLLMENT_PREFIX = "manual-";

export function isManualEnrollmentId(enrollmentId?: string): boolean {
  return Boolean(enrollmentId?.startsWith(MANUAL_ENROLLMENT_PREFIX));
}

export interface AttendanceEnrollmentRequest {
  studentId: string;
  studentName: string;
  studentCode: string;
  activityId: string;
  /** BS date (`YYYY-MM-DD`) the student attended. */
  sessionDateBS: string;
}

export interface AttendanceEnrollmentLink {
  enrollmentId: string;
  enrollmentCode: string;
  /** Per-session charge for the attendance record (0 for monthly-billed enrollments). */
  sessionFee: number;
}

function sessionFeeOf(data: { countedMonthly?: unknown; sessionFee?: unknown }): number {
  return data.countedMonthly ? 0 : Number(data.sessionFee ?? 0) || 0;
}

/**
 * Billing is calculated per enrollment: only enrollments with billing history
 * whose start date is on or before the session are invoiced. A student added
 * to an activity's attendance is therefore enrolled in that activity, using
 * the activity's own pricing, and the session's month is made billable.
 */
export async function ensureAttendanceEnrollment(
  request: AttendanceEnrollmentRequest
): Promise<AttendanceEnrollmentLink> {
  const { studentId, activityId, sessionDateBS } = request;
  const month = sessionDateBS.slice(0, 7);
  const currentMonth = getKathmanduToday().bs.slice(0, 7);

  const existing = await getDocs(
    query(
      collection(db, "enrollments"),
      where("studentId", "==", studentId),
      where("activityId", "==", activityId)
    )
  );
  const match = existing.docs.find((item) => !item.data().deletedAt);

  if (match) {
    const data = match.data();
    const updates: Record<string, unknown> = {};
    const enrollmentDate = String(data.enrollmentDate ?? "");
    if (!enrollmentDate || sessionDateBS < enrollmentDate) updates.enrollmentDate = sessionDateBS;

    if (month === currentMonth && data.status !== "Active") {
      Object.assign(updates, renewEnrollment(data, currentMonth));
    } else {
      const history = enrollmentHistory(data, currentMonth);
      if (!history.enrolledMonthsBS.includes(month) || !Array.isArray(data.enrolledMonthsBS)) {
        Object.assign(updates, history, {
          enrolledMonthsBS: [...new Set([...history.enrolledMonthsBS, month])].sort(),
        });
      }
    }
    if (data.attendanceOnly) updates.attendanceOnly = deleteField();

    if (Object.keys(updates).length > 0) {
      await updateDoc(match.ref, { ...updates, updatedAt: serverTimestamp() });
    }
    return {
      enrollmentId: match.id,
      enrollmentCode: String(data.enrollmentCode ?? ""),
      sessionFee: sessionFeeOf(data),
    };
  }

  const activitySnapshot = await getDoc(doc(db, "activities", activityId));
  if (!activitySnapshot.exists()) {
    throw new Error("The selected activity was not found, so the student could not be enrolled.");
  }
  const activity = activitySnapshot.data() as Activity;
  const countedMonthly = Boolean(activity.countedMonthly);
  const monthlyFee = countedMonthly ? Number(activity.feePerMonth ?? 0) || 0 : 0;
  const sessionFee = countedMonthly
    ? 0
    : Number(activity.feePerSession ?? activity.sessionFee ?? activity.fee ?? 0) || 0;
  const enrollmentCode = await generateEnrollmentCode();

  const reference = await addDoc(collection(db, "enrollments"), {
    enrollmentCode,
    studentId,
    studentName: request.studentName,
    studentCode: request.studentCode,
    activityId,
    enrollmentDate: sessionDateBS,
    enrollmentMonthBS: month,
    enrolledMonthsBS: [month],
    sessionFee,
    countedMonthly,
    monthlyFee,
    notes: "Enrolled when the student was added to attendance.",
    // Past-month additions keep billing history without reactivating the student today.
    status: month === currentMonth ? "Active" : "Inactive",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  return { enrollmentId: reference.id, enrollmentCode, sessionFee };
}

/**
 * Attendance saved from the picker before enrollment linking existed carries
 * a placeholder enrollment id that billing cannot charge. Enroll those
 * students and point their attendance at the real enrollment.
 */
export async function relinkManualAttendance(): Promise<number> {
  const snapshot = await getDocs(
    query(
      collection(db, "attendances"),
      where("enrollmentId", ">=", MANUAL_ENROLLMENT_PREFIX),
      where("enrollmentId", "<", `${MANUAL_ENROLLMENT_PREFIX}\uf8ff`)
    )
  );

  let relinked = 0;
  // Oldest first so each enrollment starts on the student's first attended date.
  const records = snapshot.docs
    .filter((item) => !item.data().deletedAt)
    .sort((a, b) => String(a.data().sessionDateBS ?? "").localeCompare(String(b.data().sessionDateBS ?? "")));

  for (const record of records) {
    const data = record.data();
    const sessionDateBS = String(data.sessionDateBS || data.sessionDate || "");
    if (!data.studentId || !data.activityId || !/^\d{4}-\d{2}-\d{2}$/.test(sessionDateBS)) continue;

    const link = await ensureAttendanceEnrollment({
      studentId: String(data.studentId),
      studentName: String(data.studentName ?? ""),
      studentCode: String(data.studentCode ?? ""),
      activityId: String(data.activityId),
      sessionDateBS,
    });
    await updateDoc(record.ref, {
      enrollmentId: link.enrollmentId,
      enrollmentCode: link.enrollmentCode,
      updatedAt: serverTimestamp(),
    });
    relinked += 1;
  }
  return relinked;
}

let relinkRun: Promise<number> | null = null;

/** Runs the relink once per app session; admin-only because it writes enrollments. */
export function relinkManualAttendanceOnce(): Promise<number> {
  relinkRun ??= relinkManualAttendance().catch((error) => {
    relinkRun = null;
    console.warn("Could not link added-student attendance to enrollments:", error);
    return 0;
  });
  return relinkRun;
}
