"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.nepaliMonthAt = nepaliMonthAt;
exports.enrollmentMonth = enrollmentMonth;
exports.enrollmentStatusForMonth = enrollmentStatusForMonth;
exports.enrollmentHistory = enrollmentHistory;
exports.renewEnrollment = renewEnrollment;
exports.hasEnrollmentBillingHistory = hasEnrollmentBillingHistory;
exports.isEnrollmentBillableInMonth = isEnrollmentBillableInMonth;
const nepali_date_converter_1 = __importDefault(require("nepali-date-converter"));
const isMonth = (value) => typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
/** Use Nepal's civil date even when Functions runs in UTC. */
function nepaliMonthAt(now = new Date()) {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Kathmandu", year: "numeric", month: "numeric", day: "numeric",
    }).formatToParts(now);
    const part = (type) => Number(parts.find((item) => item.type === type).value);
    const date = new nepali_date_converter_1.default(new Date(part("year"), part("month") - 1, part("day"), 12));
    return `${date.getYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}
function startMonth(enrollment) {
    if (typeof enrollment.enrollmentDate !== "string")
        return "";
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(enrollment.enrollmentDate);
    if (!match)
        return "";
    const [, year, month, day] = match;
    if (Number(year) >= 2070)
        return isMonth(`${year}-${month}`) ? `${year}-${month}` : "";
    try {
        const date = new nepali_date_converter_1.default(new Date(Number(year), Number(month) - 1, Number(day), 12));
        return `${date.getYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    }
    catch {
        return "";
    }
}
function enrollmentMonth(enrollment) {
    return isMonth(enrollment.enrollmentMonthBS) ? enrollment.enrollmentMonthBS : startMonth(enrollment);
}
function enrollmentStatusForMonth(enrollment, month) {
    return enrollment.status === "Active" && enrollmentMonth(enrollment) === month ? "Active" : "Inactive";
}
/** Freeze legacy coverage before adopting explicit monthly renewals. */
function enrollmentHistory(enrollment, currentMonth) {
    const months = new Set(Array.isArray(enrollment.enrolledMonthsBS) ? enrollment.enrolledMonthsBS.filter(isMonth) : []);
    const previous = enrollmentMonth(enrollment);
    if (previous && enrollment.status === "Active")
        months.add(previous);
    let legacyThrough = isMonth(enrollment.legacyActiveThroughMonthBS) ? enrollment.legacyActiveThroughMonthBS : "";
    if (!Array.isArray(enrollment.enrolledMonthsBS) && enrollment.status === "Active" && previous < currentMonth) {
        const [year, month] = currentMonth.split("-").map(Number);
        legacyThrough = `${month === 1 ? year - 1 : year}-${String(month === 1 ? 12 : month - 1).padStart(2, "0")}`;
    }
    return { enrolledMonthsBS: [...months].sort(), legacyActiveThroughMonthBS: legacyThrough };
}
function renewEnrollment(enrollment, currentMonth) {
    const history = enrollmentHistory(enrollment, currentMonth);
    return {
        ...history,
        enrollmentMonthBS: currentMonth,
        enrolledMonthsBS: [...new Set([...history.enrolledMonthsBS, currentMonth])].sort(),
        status: "Active",
    };
}
function hasEnrollmentBillingHistory(enrollment) {
    return enrollment.status === "Active" || Boolean(enrollment.legacyActiveThroughMonthBS)
        || (Array.isArray(enrollment.enrolledMonthsBS) && enrollment.enrolledMonthsBS.length > 0);
}
/** Expiration ends participation, not the ability to invoice previously earned fees. */
function isEnrollmentBillableInMonth(enrollment, month, currentMonth = nepaliMonthAt()) {
    if (!Array.isArray(enrollment.enrolledMonthsBS)) {
        return enrollment.status === "Active" && (month < currentMonth || month === enrollmentMonth(enrollment));
    }
    if (enrollment.enrolledMonthsBS.includes(month))
        return true;
    const start = startMonth(enrollment);
    return Boolean(start && month >= start && isMonth(enrollment.legacyActiveThroughMonthBS) && month <= enrollment.legacyActiveThroughMonthBS);
}
