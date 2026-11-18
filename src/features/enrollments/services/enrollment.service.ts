import { hydrateActivityReferences } from "@/features/activities/services/activity-reference.service";
import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  where,
} from "firebase/firestore";

import { db } from "@/firebase/config";
import { getKathmanduToday } from "@/utils/calendar-date";
import { enrollmentHistory, enrollmentStatusForMonth, renewEnrollment } from "../../../../functions/src/shared/enrollment-month";

function currentEnrollment(enrollment: Enrollment): Enrollment {
  const month = getKathmanduToday().bs.slice(0, 7);
  // Preserve participation before projecting today's status, including legacy
  // enrollments waiting for the scheduled monthly reset. This does not write data.
  return { ...enrollment, ...enrollmentHistory(enrollment, month), status: enrollmentStatusForMonth(enrollment, month) };
}

import {
  generateEnrollmentCode,
} from "./enrollment-code.service";

import type { EnrollmentFormData } from "../schemas/enrollment.schema";
import type { Enrollment } from "../types/enrollment.types";

import type { Student } from "@/features/students/types/student.types";
import type { Activity } from "@/features/activities/types/activity.types";

/* =========================================================
   GET ALL ENROLLMENTS
========================================================= */

export async function getEnrollments(): Promise<Enrollment[]> {
  const enrollmentQuery = query(
    collection(db, "enrollments"),
    orderBy("enrollmentCode", "asc")
  );

  const snapshot = await getDocs(enrollmentQuery);

  return hydrateActivityReferences(snapshot.docs.map(
    (enrollmentDoc) => ({
      id: enrollmentDoc.id,
      ...enrollmentDoc.data(),
    })
  ) as Enrollment[]).then((items) => items.map(currentEnrollment));
}

export async function getAllEnrollments(): Promise<Enrollment[]> {
  return getEnrollments();
}

/* =========================================================
   GET SINGLE ENROLLMENT
========================================================= */

export async function getEnrollmentById(
  enrollmentId: string
): Promise<Enrollment | null> {
  if (!enrollmentId) {
    return null;
  }

  const snapshot = await getDoc(
    doc(db, "enrollments", enrollmentId)
  );

  if (!snapshot.exists()) {
    return null;
  }

  return currentEnrollment((await hydrateActivityReferences([{
    id: snapshot.id,
    ...snapshot.data(),
  } as Enrollment]))[0]);
}

/* =========================================================
   GET STUDENTS
========================================================= */

export async function getStudentsForEnrollment(): Promise<Student[]> {
  const snapshot = await getDocs(
    collection(db, "students")
  );

  return snapshot.docs.map(
    (studentDoc) => ({
      id: studentDoc.id,
      ...studentDoc.data(),
    })
  ) as Student[];
}

/* =========================================================
   GET ACTIVITIES
========================================================= */

export async function getActivitiesForEnrollment(): Promise<Activity[]> {
  const snapshot = await getDocs(
    collection(db, "activities")
  );

  return snapshot.docs.map(
    (activityDoc) => ({
      id: activityDoc.id,
      ...activityDoc.data(),
    })
  ) as Activity[];
}

export class DuplicateEnrollmentError extends Error {
  readonly enrollment: Enrollment;

  constructor(enrollment: Enrollment) {
    super("This student already has an enrollment in the selected activity.");
    this.name = "DuplicateEnrollmentError";
    this.enrollment = enrollment;
  }
}

async function ensureEnrollmentIsUnique(
  studentId: string,
  activityId: string,
  enrollmentId?: string
): Promise<void> {
  const snapshot = await getDocs(
    query(
      collection(db, "enrollments"),
      where("studentId", "==", studentId),
      where("activityId", "==", activityId)
    )
  );

  const duplicate = snapshot.docs.find(
    (enrollmentDoc) => enrollmentDoc.id !== enrollmentId
  );

  if (duplicate) {
    const [enrollment] = await hydrateActivityReferences([{ ...duplicate.data(), id: duplicate.id } as Enrollment]);
    throw new DuplicateEnrollmentError(currentEnrollment(enrollment));
  }
}

/* =========================================================
   ADD ENROLLMENT
========================================================= */

export async function addEnrollment(
  data: EnrollmentFormData
): Promise<string> {
  await ensureEnrollmentIsUnique(data.studentId, data.activityId);

  const enrollmentCode = await generateEnrollmentCode();

  const studentSnapshot = await getDoc(
    doc(db, "students", data.studentId)
  );

  const activitySnapshot = await getDoc(
    doc(db, "activities", data.activityId)
  );

  if (!studentSnapshot.exists()) {
    throw new Error("Selected student was not found.");
  }

  if (!activitySnapshot.exists()) {
    throw new Error("Selected activity was not found.");
  }

  const student = studentSnapshot.data();
  const activity = activitySnapshot.data() as Activity;

  const countedMonthly = Boolean(activity.countedMonthly);
  const numMonthlyFee = countedMonthly ? Number(activity.feePerMonth ?? 0) : 0;
  const numSessionFee = countedMonthly
    ? 0
    : data.sessionFee
      ? Number(data.sessionFee)
      : (activity.feePerSession ?? activity.sessionFee ?? activity.fee ?? 0);

  if (countedMonthly && numMonthlyFee <= 0) {
    throw new Error("Selected monthly activity does not have a monthly fee configured.");
  }

  const enrollmentMonthBS = getKathmanduToday().bs.slice(0, 7);
  const docRef = await addDoc(
    collection(db, "enrollments"),
    {
      enrollmentCode,

      studentId: data.studentId,
      studentName: student.fullName ?? "",
      studentCode: student.studentCode ?? "",

      activityId: data.activityId,

      enrollmentDate: data.enrollmentDate,
      enrollmentMonthBS,
      enrolledMonthsBS: data.status === "Active" ? [enrollmentMonthBS] : [],
      sessionFee: numSessionFee,
      countedMonthly,
      monthlyFee: numMonthlyFee,

      notes: data.notes ?? "",
      status: data.status,

      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }
  );

  return docRef.id;
}

/* =========================================================
   UPDATE ENROLLMENT
========================================================= */

export async function updateEnrollment(
  enrollmentId: string,
  data: EnrollmentFormData
): Promise<void> {
  if (!enrollmentId) {
    throw new Error("Enrollment ID is required.");
  }

  await ensureEnrollmentIsUnique(
    data.studentId,
    data.activityId,
    enrollmentId
  );

  const studentSnapshot = await getDoc(
    doc(db, "students", data.studentId)
  );

  const activitySnapshot = await getDoc(
    doc(db, "activities", data.activityId)
  );

  if (!studentSnapshot.exists()) {
    throw new Error("Selected student was not found.");
  }

  if (!activitySnapshot.exists()) {
    throw new Error("Selected activity was not found.");
  }

  const student = studentSnapshot.data();
  const activity = activitySnapshot.data() as Activity;

  const countedMonthly = Boolean(activity.countedMonthly);
  const numMonthlyFee = countedMonthly ? Number(activity.feePerMonth ?? 0) : 0;
  const numSessionFee = countedMonthly
    ? 0
    : data.sessionFee
      ? Number(data.sessionFee)
      : (activity.feePerSession ?? activity.sessionFee ?? activity.fee ?? 0);

  if (countedMonthly && numMonthlyFee <= 0) {
    throw new Error("Selected monthly activity does not have a monthly fee configured.");
  }

  const enrollmentRef = doc(db, "enrollments", enrollmentId);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(enrollmentRef);
    if (!snapshot.exists()) throw new Error("Enrollment not found.");
    const month = getKathmanduToday().bs.slice(0, 7);
    transaction.update(enrollmentRef, {
      ...(data.status === "Active" ? renewEnrollment(snapshot.data(), month) : enrollmentHistory(snapshot.data(), month)),
      studentId: data.studentId,
      studentName: student.fullName ?? "",
      studentCode: student.studentCode ?? "",

      activityId: data.activityId,
      activityName: deleteField(),
      activityCode: deleteField(),

      enrollmentDate: data.enrollmentDate,
      sessionFee: numSessionFee,
      countedMonthly,
      monthlyFee: numMonthlyFee,

      notes: data.notes ?? "",
      status: data.status,

      updatedAt: serverTimestamp(),
    });
  });
}

/* =========================================================
   DELETE ENROLLMENT
========================================================= */

export async function deleteEnrollment(
  enrollmentId: string
): Promise<void> {
  if (!enrollmentId) {
    throw new Error("Enrollment ID is required.");
  }

  await deleteDoc(
    doc(db, "enrollments", enrollmentId)
  );
}

/** Revoke/reactivate without deleting the enrollment or its attendance history. */
export async function setEnrollmentStatus(enrollmentId: string, status: Enrollment["status"]): Promise<void> {
  if (!enrollmentId) throw new Error("Enrollment ID is required.");
  if (status !== "Active" && status !== "Inactive") throw new Error("Invalid enrollment status.");
  const reference = doc(db, "enrollments", enrollmentId);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(reference);
    if (!snapshot.exists()) throw new Error("Enrollment not found.");
    const month = getKathmanduToday().bs.slice(0, 7);
    transaction.update(reference, {
      ...(status === "Active" ? renewEnrollment(snapshot.data(), month) : enrollmentHistory(snapshot.data(), month)),
      status,
      updatedAt: serverTimestamp(),
    });
  });
}

/** Manual billing explicitly authorizes its selected past/future charge months. */
export async function includeEnrollmentBillingMonths(enrollmentId: string, months: string[]): Promise<void> {
  const reference = doc(db, "enrollments", enrollmentId);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(reference);
    if (!snapshot.exists()) throw new Error("Enrollment not found.");
    const history = enrollmentHistory(snapshot.data(), getKathmanduToday().bs.slice(0, 7));
    if (Array.isArray(snapshot.data().enrolledMonthsBS) && months.every((month) => snapshot.data().enrolledMonthsBS.includes(month))) return;
    transaction.update(reference, {
      ...history,
      enrolledMonthsBS: [...new Set([...history.enrolledMonthsBS, ...months])].sort(),
      updatedAt: serverTimestamp(),
    });
  });
}
