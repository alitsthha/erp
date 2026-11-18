import { FieldPath, FieldValue, getFirestore, type Firestore, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { DATABASE_RESET_PATH } from "./database-reset";
import { enrollmentHistory, enrollmentMonth, nepaliMonthAt } from "./shared/enrollment-month";

export async function resetExpiredEnrollments(db: Firestore, now = new Date()): Promise<number> {
  const month = nepaliMonthAt(now);
  let last: QueryDocumentSnapshot | undefined;
  let changed = 0;
  while (true) {
    let query = db.collection("enrollments").where("status", "==", "Active")
      .orderBy(FieldPath.documentId()).limit(200);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    if (page.empty) return changed;
    const count = await db.runTransaction(async (transaction) => {
      // Re-read under the transaction so a renewal racing the job is preserved.
      const [maintenance, ...enrollments] = await transaction.getAll(db.doc(DATABASE_RESET_PATH), ...page.docs.map((item) => item.ref));
      if (maintenance.exists) return null;
      let updated = 0;
      for (const snapshot of enrollments) {
        const enrollment = snapshot.data();
        if (!enrollment || enrollment.deletedAt || enrollment.status !== "Active") continue;
        const cycle = enrollmentMonth(enrollment);
        if (enrollment.enrollmentMonthBS ? cycle >= month : cycle === month) continue;
        transaction.update(snapshot.ref, {
          ...enrollmentHistory(enrollment, month),
          status: "Inactive",
          monthlyResetMonthBS: month,
          updatedAt: FieldValue.serverTimestamp(),
        });
        updated++;
      }
      return updated;
    });
    if (count === null) return changed;
    changed += count;
    last = page.docs[page.docs.length - 1];
  }
}

// Daily reconciliation also catches a missed first-of-month run. Current-month
// renewals are untouched, making retries safe throughout the month.
export const resetMonthlyEnrollments = onSchedule({
  schedule: "0 0 * * *",
  timeZone: "Asia/Kathmandu",
  retryCount: 3,
  minBackoffSeconds: 60,
  maxInstances: 1,
  timeoutSeconds: 540,
}, async () => {
  const changed = await resetExpiredEnrollments(getFirestore());
  console.info("Monthly enrollment reset", { changed });
});
