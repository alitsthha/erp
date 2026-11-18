"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resetMonthlyEnrollments = void 0;
exports.resetExpiredEnrollments = resetExpiredEnrollments;
const firestore_1 = require("firebase-admin/firestore");
const scheduler_1 = require("firebase-functions/v2/scheduler");
const database_reset_1 = require("./database-reset");
const enrollment_month_1 = require("./shared/enrollment-month");
async function resetExpiredEnrollments(db, now = new Date()) {
    const month = (0, enrollment_month_1.nepaliMonthAt)(now);
    let last;
    let changed = 0;
    while (true) {
        let query = db.collection("enrollments").where("status", "==", "Active")
            .orderBy(firestore_1.FieldPath.documentId()).limit(200);
        if (last)
            query = query.startAfter(last);
        const page = await query.get();
        if (page.empty)
            return changed;
        const count = await db.runTransaction(async (transaction) => {
            // Re-read under the transaction so a renewal racing the job is preserved.
            const [maintenance, ...enrollments] = await transaction.getAll(db.doc(database_reset_1.DATABASE_RESET_PATH), ...page.docs.map((item) => item.ref));
            if (maintenance.exists)
                return null;
            let updated = 0;
            for (const snapshot of enrollments) {
                const enrollment = snapshot.data();
                if (!enrollment || enrollment.deletedAt || enrollment.status !== "Active")
                    continue;
                const cycle = (0, enrollment_month_1.enrollmentMonth)(enrollment);
                if (enrollment.enrollmentMonthBS ? cycle >= month : cycle === month)
                    continue;
                transaction.update(snapshot.ref, {
                    ...(0, enrollment_month_1.enrollmentHistory)(enrollment, month),
                    status: "Inactive",
                    monthlyResetMonthBS: month,
                    updatedAt: firestore_1.FieldValue.serverTimestamp(),
                });
                updated++;
            }
            return updated;
        });
        if (count === null)
            return changed;
        changed += count;
        last = page.docs[page.docs.length - 1];
    }
}
// Daily reconciliation also catches a missed first-of-month run. Current-month
// renewals are untouched, making retries safe throughout the month.
exports.resetMonthlyEnrollments = (0, scheduler_1.onSchedule)({
    schedule: "0 0 * * *",
    timeZone: "Asia/Kathmandu",
    retryCount: 3,
    minBackoffSeconds: 60,
    maxInstances: 1,
    timeoutSeconds: 540,
}, async () => {
    const changed = await resetExpiredEnrollments((0, firestore_1.getFirestore)());
    console.info("Monthly enrollment reset", { changed });
});
