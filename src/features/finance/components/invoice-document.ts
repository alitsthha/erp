import type { Student } from "@/features/students/types/student.types";
import type { Invoice } from "../types/invoice.types";

export interface InvoiceOrganization {
  name: string;
  tagline: string;
  address: string;
  phone: string;
  email: string;
  website: string;
}

export interface InvoiceDocumentProps {
  invoice: Invoice;
  customer: Student | null;
  organization: InvoiceOrganization;
  pan: string;
}

export const INVOICE_COLORS = {
  blue: "#1776bc",
  navy: "#103f63",
  yellow: "#fecd08",
  green: "#41b864",
  paper: "#fffdf8",
  ink: "#203747",
  muted: "#607481",
  border: "#d9e2e6",
  tint: "#eef6fc",
};

export function invoiceMoney(amount: number): string {
  return `NPR ${new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)}`;
}

interface BillingLineDisplay {
  manualAmount?: number;
  countedMonthly?: boolean;
  billedMonths?: string[];
  monthlyFee: number;
  monthlyFeeAmount?: number;
  amount?: number;
  sessionFee: number;
  sessionCount?: number;
  attendedSessions?: number;
  takenSessions?: number;
  heldSessions?: number;
  advanceSessions?: number;
  attendanceDates?: string[];
  advanceAttendanceDates?: string[];
}

export function billingLineQuantity(line: BillingLineDisplay): string {
  if (line.manualAmount !== undefined) return "1 charge";
  if (line.countedMonthly) {
    const months = line.billedMonths?.length ?? (line.monthlyFee > 0
      ? Math.round((line.monthlyFeeAmount ?? line.amount ?? line.monthlyFee) / line.monthlyFee) : 1);
    return `${months} ${months === 1 ? "month" : "months"}`;
  }
  // Match the classes charged on this invoice, including partial selections.
  return String(line.sessionCount ?? line.attendedSessions ?? line.takenSessions ?? 0);
}

export function billingLineDetail(line: BillingLineDisplay): string {
  if (line.manualAmount !== undefined) {
    return `Manual total · ${billingLineDetail({ ...line, manualAmount: undefined })}`;
  }
  if (line.countedMonthly) return line.billedMonths?.length ? `Monthly: ${line.billedMonths.join(", ")} BS` : "Monthly fee";
  const dates = [...new Set(line.attendanceDates ?? [])].sort();
  if (!dates.length) {
    return line.advanceSessions
      ? `Includes ${line.advanceSessions} advance ${line.advanceSessions === 1 ? "class" : "classes"}; class dates not recorded`
      : "Class dates not recorded";
  }
  // Saved invoices store the advance count; those classes are the latest dates
  // in the frozen attendance list. Previews also supply the exact advance dates.
  const advanceDates = new Set(line.advanceAttendanceDates ?? (line.advanceSessions ? dates.slice(-line.advanceSessions) : []));
  return `Class dates (BS): ${dates.map((date) => advanceDates.has(date) ? `${date} (advance)` : date).join(", ")}`;
}

export function billingLineRate(line: BillingLineDisplay): number {
  if (line.manualAmount !== undefined) return line.manualAmount;
  return line.countedMonthly ? line.monthlyFee : line.sessionFee;
}

export function invoiceRecipient({ invoice, customer }: InvoiceDocumentProps) {
  return {
    name: customer?.guardianName || customer?.parentName || "Parent / Guardian",
    student: customer?.fullName || invoice.studentName,
    phone: customer?.guardianPhone || customer?.parentPhone,
    email: customer?.guardianEmail || customer?.parentEmail || customer?.studentEmail,
    address: customer?.address,
  };
}

export const INVOICE_PAYMENT_ACCOUNT = {
  name: "Young explorers academy Private limited",
  number: "2222040019316508",
  qrImage: "/pays.jpeg",
};
