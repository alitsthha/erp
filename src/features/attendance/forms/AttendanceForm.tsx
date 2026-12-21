import { isEnrollmentActiveOn } from "@/features/enrollments/utils/enrollment-eligibility";
import SafeForm from "@/components/forms/SafeForm";
import SearchableSelect from "@/components/forms/SearchableSelect";
import ListSortControl from "@/components/common/ListSortControl";
import PaginatedList from "@/components/common/PaginatedList";
import { useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  CheckCircle2,
  Save,
  Search,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
} from "lucide-react";
import { useNavigate } from "react-router-dom";

import type {
  Attendance,
  BillingStatus,
} from "@/features/attendance/types/attendance.types";

import type { Enrollment } from "@/features/enrollments/types/enrollment.types";

import {
  getAttendanceByDate,
  saveBatchAttendance,
} from "../services/attendance.service";

import { getCurrentBSDate } from "@/utils/nepali-date";
import NepaliDatePickerInput from "@/components/forms/NepaliDatePickerInput";
import { useAuth } from "@/app/providers/AuthProvider";
import { isActivityAllowedForRole, isTeacherRole } from "@/lib/rbac";
import { getStudents } from "@/features/students/services/student-list.service";
import { getActivityById } from "@/features/activities/services/activity.service";
import AddStudentsDialog, { type AddableStudent } from "../components/AddStudentsDialog";
import {
  ensureAttendanceEnrollment,
  isManualEnrollmentId,
  MANUAL_ENROLLMENT_PREFIX,
} from "../services/attendance-enrollment.service";

interface ActivityOption {
  id: string;
  name: string;
  code: string;
}

interface AttendanceFormProps {
  enrollments: Enrollment[];

  initialData?: Attendance;

  isLoading?: boolean;

  attendanceDate?: string;

  activityId?: string;

  activityName?: string;

  activities?: ActivityOption[];

  onActivityChange?: (activityId: string) => void;

  onSuccess?: (dateBS: string) => void;
}

interface RosterItem {
  attendanceId?: string;

  enrollmentId: string;
  enrollmentCode: string;

  studentId: string;
  studentName: string;
  studentCode: string;

  activityId: string;
  activityName: string;
  activityCode: string;

  status: "Present" | "Absent";

  sessionFee: number;

  dueAmount: number;

  notes?: string;

  /** Added from the "Add students" picker rather than the enrollment roster. */
  manuallyAdded?: boolean;
}

/** Placeholder enrollment id for a student recorded without an enrollment in the activity. */
function manualEnrollmentId(studentId: string, activityId: string) {
  return `${MANUAL_ENROLLMENT_PREFIX}${studentId}-${activityId}`;
}

export default function AttendanceForm({
  enrollments,
  initialData,
  isLoading = false,
  attendanceDate,
  activityId = "",
  activityName = "All Activities",
  activities = [],
  onActivityChange,
  onSuccess,
}: AttendanceFormProps) {
  const navigate = useNavigate();

  const [sessionDate, setSessionDate] = useState<string>(
    attendanceDate ||
      initialData?.sessionDateBS ||
      initialData?.sessionDate ||
      getCurrentBSDate()
  );

  const [roster, setRoster] = useState<RosterItem[]>([]);
  const [savedRoster, setSavedRoster] = useState("[]");
  const rosterHasChanges = JSON.stringify(roster) !== savedRoster;

  const [isFetchingAttendance, setIsFetchingAttendance] =
    useState(false);

  const [isSaving, setIsSaving] = useState(false);

  const [searchTerm, setSearchTerm] = useState("");

  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  const hasActivityFilter = Boolean(activityId);

  /*
   * Keep date synchronized with parent.
   */
  useEffect(() => {
    if (attendanceDate) {
      setSessionDate(attendanceDate);
    }
  }, [attendanceDate]);

  const { role, activityIds, isAdmin } = useAuth();

  /*
   * Enrollments eligible on the selected attendance date.
   */
  const activeEnrollments = useMemo(() => {
    return enrollments.filter((enrollment) => {
      if (!isActivityAllowedForRole(role, enrollment.activityName, enrollment.activityCode, activityIds, enrollment.activityId)) {
        return false;
      }

      return (!activityId || enrollment.activityId === activityId) &&
        isEnrollmentActiveOn(enrollment, sessionDate);
    });
  }, [enrollments, activityId, sessionDate, role, activityIds]);

  /*
   * Load attendance for selected date.
   */
  useEffect(() => {
    let cancelled = false;

    async function loadAttendanceForDate() {
      if (
        !sessionDate ||
        (activeEnrollments.length === 0 && !activityId)
      ) {
        setRoster([]);
        return;
      }

      setIsFetchingAttendance(true);

      try {
        const existingRecords =
          await getAttendanceByDate(sessionDate);

        if (cancelled) {
          return;
        }

        const recordMap =
          new Map<string, Attendance>();

        existingRecords.forEach((record) => {
          /*
           * If an activity is selected, only use
           * records belonging to that activity.
           */
          if (
            activityId &&
            record.activityId !== activityId
          ) {
            return;
          }

          recordMap.set(
            record.enrollmentId,
            record
          );
        });

        const newRoster: RosterItem[] =
          activeEnrollments.map((enrollment) => {
            const enrollmentId =
              enrollment.id ?? "";

            const existing =
              recordMap.get(enrollmentId);

            const sessionFee =
              Number(
                existing?.sessionFee ??
                  enrollment.sessionFee ??
                  0
              ) || 0;

            const dueAmount =
              existing?.status === "Absent"
                ? 0
                : Number(
                    existing?.dueAmount ??
                      sessionFee
                  ) || 0;

            return {
              attendanceId:
                existing?.id,

              enrollmentId,

              enrollmentCode:
                enrollment.enrollmentCode ?? "",

              studentId:
                enrollment.studentId ?? "",

              studentName:
                enrollment.studentName ??
                "Student",

              studentCode:
                enrollment.studentCode ?? "",

              activityId:
                enrollment.activityId ?? "",

              activityName:
                enrollment.activityName ??
                "Activity",

              activityCode:
                enrollment.activityCode ?? "",

              status:
                existing?.status ??
                "Present",

              sessionFee,

              dueAmount,

              notes:
                existing?.notes ?? "",
            };
          });

        /*
         * Students added manually on this date (not on the enrollment
         * roster) keep their saved attendance visible for the activity.
         */
        if (activityId) {
          const listed = new Set(newRoster.map((item) => `${item.studentId}_${item.activityId}`));
          existingRecords.forEach((record) => {
            const key = `${record.studentId}_${record.activityId}`;
            if (
              record.activityId !== activityId ||
              listed.has(key) ||
              !isActivityAllowedForRole(role, record.activityName, record.activityCode, activityIds, record.activityId)
            ) {
              return;
            }
            listed.add(key);
            newRoster.push({
              attendanceId: record.id,
              enrollmentId: record.enrollmentId,
              enrollmentCode: record.enrollmentCode ?? "",
              studentId: record.studentId,
              studentName: record.studentName || "Student",
              studentCode: record.studentCode ?? "",
              activityId: record.activityId,
              activityName: record.activityName || activityName,
              activityCode: record.activityCode ?? "",
              status: record.status,
              sessionFee: Number(record.sessionFee) || 0,
              dueAmount: record.status === "Absent" ? 0 : Number(record.dueAmount ?? record.sessionFee) || 0,
              notes: record.notes ?? "",
              manuallyAdded: true,
            });
          });
        }

        setRoster(newRoster);
        setSavedRoster(JSON.stringify(newRoster));
      } catch (error) {
        console.error(
          "Error loading attendance:",
          error
        );

        if (!cancelled) {
          setRoster([]);
        }
      } finally {
        if (!cancelled) {
          setIsFetchingAttendance(false);
        }
      }
    }

    void loadAttendanceForDate();

    return () => {
      cancelled = true;
    };
  }, [
    sessionDate,
    activeEnrollments,
    activityId,
    activityName,
    role,
    activityIds,
  ]);

  /*
   * Add students picker.
   */
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [systemStudents, setSystemStudents] = useState<AddableStudent[] | null>(null);
  const [isLoadingStudents, setIsLoadingStudents] = useState(false);

  const activityEnrollments = useMemo(
    () => enrollments.filter((enrollment) => activityId && enrollment.activityId === activityId),
    [enrollments, activityId]
  );

  const enrolledStudentIds = useMemo(
    () => new Set(activityEnrollments.filter((enrollment) => !enrollment.attendanceOnly).map((enrollment) => enrollment.studentId)),
    [activityEnrollments]
  );



  const addableStudents = useMemo(
    () => (systemStudents ?? []).map((student) => ({ ...student, enrolled: enrolledStudentIds.has(student.id) })),
    [systemStudents, enrolledStudentIds]
  );

  const rosterStudentIds = useMemo(
    () => new Set(roster.filter((item) => item.activityId === activityId).map((item) => item.studentId)),
    [roster, activityId]
  );

  const openAddStudents = async () => {
    if (!activityId) return;
    setIsAddDialogOpen(true);
    if (systemStudents) return;

    setIsLoadingStudents(true);
    try {
      const students = await getStudents();
      setSystemStudents(
        students
          .filter((student) => student.status !== "Inactive")
          .map((student) => ({
            id: student.id,
            fullName: student.fullName || "Student",
            studentCode: student.studentCode || "",
            enrolled: false,
          }))
          .sort((a, b) => a.fullName.localeCompare(b.fullName))
      );
    } catch (error) {
      // Staff without student-module access still see students known from enrollments.
      console.warn("Could not load students, falling back to enrollments:", error);
      const fromEnrollments = new Map<string, AddableStudent>();
      enrollments.forEach((enrollment) => {
        if (enrollment.studentId && !fromEnrollments.has(enrollment.studentId)) {
          fromEnrollments.set(enrollment.studentId, {
            id: enrollment.studentId,
            fullName: enrollment.studentName || "Student",
            studentCode: enrollment.studentCode || "",
            enrolled: false,
          });
        }
      });
      setSystemStudents(Array.from(fromEnrollments.values()).sort((a, b) => a.fullName.localeCompare(b.fullName)));
    } finally {
      setIsLoadingStudents(false);
    }
  };

  const handleAddStudents = async (selected: AddableStudent[]) => {
    setIsAddDialogOpen(false);
    if (!activityId || selected.length === 0) return;

    const needsActivityFee = selected.some((student) => !enrolledStudentIds.has(student.id));
    let activityFee = 0;
    let activityCode = "";
    if (needsActivityFee) {
      try {
        const activity = await getActivityById(activityId);
        activityCode = activity?.activityCode ?? "";
        activityFee = activity?.countedMonthly
          ? 0
          : Number(activity?.feePerSession ?? activity?.sessionFee ?? activity?.fee ?? 0) || 0;
      } catch (error) {
        console.warn("Could not load activity fee:", error);
      }
    }

    setRoster((previous) => {
      const listed = new Set(previous.filter((item) => item.activityId === activityId).map((item) => item.studentId));
      const additions: RosterItem[] = selected
        .filter((student) => !listed.has(student.id))
        .map((student) => {
          // Prefer the enrollment active on this date, then the most recent one.
          const studentEnrollments = activityEnrollments
            .filter((enrollment) => enrollment.studentId === student.id)
            .sort((a, b) => String(b.enrollmentDate ?? "").localeCompare(String(a.enrollmentDate ?? "")));
          const enrollment =
            studentEnrollments.find((item) => isEnrollmentActiveOn(item, sessionDate)) ?? studentEnrollments[0];
          const sessionFee = Number(enrollment ? enrollment.sessionFee ?? 0 : activityFee) || 0;

          return {
            enrollmentId: enrollment?.id ?? manualEnrollmentId(student.id, activityId),
            enrollmentCode: enrollment?.enrollmentCode ?? "",
            studentId: student.id,
            studentName: student.fullName,
            studentCode: student.studentCode,
            activityId,
            activityName: enrollment?.activityName || activityName,
            activityCode: enrollment?.activityCode || activityCode,
            status: "Present",
            sessionFee,
            dueAmount: sessionFee,
            notes: "",
            manuallyAdded: true,
          };
        });
      return [...previous, ...additions];
    });
  };

  const handleRemoveAdded = (enrollmentId: string) => {
    setRoster((previous) => previous.filter((item) => item.enrollmentId !== enrollmentId || item.attendanceId));
  };

  /*
   * Search.
   */
  const filteredRoster = useMemo(() => {
    const term =
      searchTerm.trim().toLowerCase();

    if (!term) {
      return roster;
    }

    return roster.filter((item) => {
      return (
        item.studentName
          .toLowerCase()
          .includes(term) ||
        item.studentCode
          .toLowerCase()
          .includes(term) ||
        item.activityName
          .toLowerCase()
          .includes(term) ||
        item.activityCode
          .toLowerCase()
          .includes(term)
      );
    });
  }, [roster, searchTerm]);

  /*
   * Statistics.
   */
  const presentCount = useMemo(() => {
    return roster.filter(
      (item) => item.status === "Present"
    ).length;
  }, [roster]);

  const absentCount = useMemo(() => {
    return roster.filter(
      (item) => item.status === "Absent"
    ).length;
  }, [roster]);

  /*
   * Toggle status.
   */
  const handleStatusToggle = (
    enrollmentId: string,
    status: "Present" | "Absent"
  ) => {
    setRoster((previous) =>
      previous.map((item) => {
        if (
          item.enrollmentId !==
          enrollmentId
        ) {
          return item;
        }

        return {
          ...item,
          status,

          dueAmount:
            status === "Present"
              ? Number(item.sessionFee) || 0
              : 0,
        };
      })
    );
  };

  /*
   * Notes.
   */
  const handleNotesChange = (
    enrollmentId: string,
    notes: string
  ) => {
    setRoster((previous) =>
      previous.map((item) =>
        item.enrollmentId === enrollmentId
          ? {
              ...item,
              notes,
            }
          : item
      )
    );
  };

  /*
   * Mark all.
   */
  const handleMarkAll = (
    status: "Present" | "Absent"
  ) => {
    setRoster((previous) =>
      previous.map((item) => ({
        ...item,

        status,

        dueAmount:
          status === "Present"
            ? Number(item.sessionFee) || 0
            : 0,
      }))
    );
  };

  const handleClearAttendance = () => {
    setRoster((previous) =>
      previous.map((item) => ({
        ...item,
        status: "Absent",
        dueAmount: 0,
        notes: "",
      }))
    );
  };

  /*
   * Save.
   */
  const handleSave = async (
    event: React.FormEvent
  ) => {
    event.preventDefault();

    if (
      roster.length === 0 ||
      isSaving
    ) {
      return;
    }

    const review = `Review attendance for ${sessionDate} (${activityName})\n${roster.length} enrollments: ${presentCount} present, ${absentCount} absent.\nSession charges: Rs. ${roster.reduce((sum, item) => sum + (item.status === "Present" ? Number(item.sessionFee) || 0 : 0), 0).toLocaleString()}.\nSave this attendance?`;
    if (!window.confirm(review)) return;

    setIsSaving(true);
    setSaveSuccess(null);

    try {
      /*
       * Billing is calculated per enrollment. Students added from the
       * picker are enrolled in the activity (or their existing enrollment
       * is made billable for this month) so their sessions are invoiced.
       */
      // Sequential: each new enrollment reserves the next enrollment code.
      const linkedRoster: RosterItem[] = [];
      for (const item of roster) {
        if (!item.manuallyAdded && !isManualEnrollmentId(item.enrollmentId)) {
          linkedRoster.push(item);
          continue;
        }
        const link = await ensureAttendanceEnrollment({
          studentId: item.studentId,
          studentName: item.studentName,
          studentCode: item.studentCode,
          activityId: item.activityId,
          sessionDateBS: sessionDate,
        });
        linkedRoster.push({
          ...item,
          enrollmentId: link.enrollmentId,
          enrollmentCode: link.enrollmentCode,
          sessionFee: link.sessionFee,
          dueAmount: item.status === "Present" ? link.sessionFee : 0,
        });
      }

      const recordsToSave =
        linkedRoster.map((item) => {
          const isPresent =
            item.status === "Present";

          const chargeAmount =
            isPresent
              ? Number(item.sessionFee) || 0
              : 0;

          /*
           * IMPORTANT:
           *
           * Explicitly type this as BillingStatus.
           * This fixes TS2345.
           */
          const billingStatus: BillingStatus =
            chargeAmount > 0
              ? "Due"
              : "No Charge";

          return {
            id: item.attendanceId,

            enrollmentId:
              item.enrollmentId,

            enrollmentCode:
              item.enrollmentCode,

            studentId:
              item.studentId,

            studentName:
              item.studentName,

            studentCode:
              item.studentCode,

            activityId:
              item.activityId,

            activityName:
              item.activityName,

            activityCode:
              item.activityCode,

            sessionDate:
              sessionDate,

            sessionDateBS:
              sessionDate,

            status:
              item.status,

            sessionFee:
              Number(item.sessionFee) || 0,

            chargeAmount,

            dueAmount:
              chargeAmount,

            billingStatus,

            notes:
              item.notes ?? "",
          };
        });

      await saveBatchAttendance(
        recordsToSave
      );

      setRoster(linkedRoster);
      setSavedRoster(JSON.stringify(linkedRoster));
      setSaveSuccess(
        `Attendance for ${sessionDate} saved successfully.`
      );

      window.setTimeout(() => {
        setSaveSuccess(null);
      }, 3000);

      if (onSuccess) {
        onSuccess(sessionDate);
      } else {
        navigate("/attendance");
      }
    } catch (error) {
      console.error(
        "Error saving attendance:",
        error
      );

      alert(
        "Failed to save attendance. Please try again."
      );
    } finally {
      setIsSaving(false);
    }
  };

  /*
   * JSX below this point can remain the same
   * as your current JSX.
   */

  return (
    <SafeForm
      dirty={rosterHasChanges}
      saved={saveSuccess}
      onSubmit={handleSave}
      className="w-full space-y-6"
    >
      <div className="ui-surface p-5 sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">
              Attendance roster
            </p>
            <h2 className="ui-section-title mt-2">
              {activityName}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Mark each enrolled student as present or absent to generate session fee automatically.
            </p>
          </div>

          <div className="w-full max-w-md">
            <NepaliDatePickerInput
              label="Session Date"
              value={sessionDate}
              onChange={(value) => {
                if (!rosterHasChanges || window.confirm("Discard your attendance changes and switch dates?")) setSessionDate(value);
              }}
              helperText="Students are shown according to enrollment for the selected BS date."
            />
          </div>
        </div>

        {(role === "admin" || isTeacherRole(role)) && (
          <div className="mt-5 grid gap-4 md:grid-cols-[1fr_auto]">
            <div>
              <label htmlFor="attendance-activity" className="mb-2 block text-sm font-medium text-slate-700">
                Filter by activity
              </label>
              <SearchableSelect
                id="attendance-activity"
                value={activityId}
                onChange={(event) => {
                  if (!rosterHasChanges || window.confirm("Discard your attendance changes and switch activities?")) onActivityChange?.(event.target.value);
                }}
                disabled={isLoading || activities.length === 0}
                className="ui-field w-full px-3 text-slate-900 outline-none transition focus:border-brand-600 focus:ring-2 focus:ring-slate-200 disabled:cursor-not-allowed disabled:bg-slate-100"
              >
                <option value="">All activities</option>
                {activities.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </SearchableSelect>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                {isLoading ? "Loading..." : hasActivityFilter ? "Filtered view" : "All enrollments"}
              </div>
              <button
                type="button"
                onClick={() => void openAddStudents()}
                disabled={!hasActivityFilter || isLoading || isFetchingAttendance}
                title={hasActivityFilter ? "Add students to this attendance" : "Select an activity first to add students"}
                className="inline-flex items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-sm font-medium text-brand-700 transition hover:bg-brand-100 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
              >
                <UserPlus size={16} />
                Add Students
              </button>
            </div>
          </div>
        )}

        <div className="mt-5 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="relative w-full md:max-w-md">
            <Search className="ui-field-icon h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Search student, code, or activity"
              className="ui-field w-full bg-slate-50 ui-field-leading pr-4 text-slate-900 outline-none transition focus:border-brand-600 focus:bg-white focus:ring-2 focus:ring-slate-200"
            />
          </div>

          <ListSortControl />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleMarkAll("Present")}
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700 transition hover:bg-emerald-100"
            >
              <UserCheck size={16} />
              Mark All Present
            </button>
            <button
              type="button"
              onClick={() => handleMarkAll("Absent")}
              className="inline-flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700 transition hover:bg-rose-100"
            >
              <UserX size={16} />
              Mark All Absent
            </button>
            <button
              type="button"
              onClick={handleClearAttendance}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
            >
              Clear Attendance
            </button>
          </div>
        </div>

        {!hasActivityFilter && (
          <p className="mt-3 text-xs text-slate-500">
            Select an activity to add students who are not on the roster.
          </p>
        )}

        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs uppercase tracking-wide text-slate-400">Present</p>
            <p className="mt-2 text-2xl font-bold text-slate-900">{presentCount}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs uppercase tracking-wide text-slate-400">Absent</p>
            <p className="mt-2 text-2xl font-bold text-slate-900">{absentCount}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs uppercase tracking-wide text-slate-400">Total</p>
            <p className="mt-2 text-2xl font-bold text-slate-900">{roster.length}</p>
          </div>
        </div>
      </div>

      <div className="ui-surface overflow-hidden">
        {isFetchingAttendance ? (
          <div className="flex items-center justify-center gap-3 p-10 text-sm text-slate-500">
            <CalendarDays className="h-4 w-4 animate-pulse" />
            Loading attendance for this date...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="ui-table">
              <thead className="ui-table-head">
                <tr>
                  <th className="px-4 py-3 font-semibold">Student</th>
                  <th className="px-4 py-3 font-semibold">Activity</th>
                  {isAdmin && <th className="px-4 py-3 font-semibold">Session fee</th>}
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRoster.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? 5 : 4} className="px-4 py-12 text-center text-sm text-slate-500">
                      No students found for this selection.
                    </td>
                  </tr>
                ) : (
                  <PaginatedList showSort={false} items={filteredRoster} table>{(item) => (
                    <tr key={item.enrollmentId} className="hover:bg-slate-50">
                      <td className="px-4 py-3 align-top">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900">{item.studentName}</span>
                          {item.manuallyAdded && (
                            <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-700">Added</span>
                          )}
                          {item.manuallyAdded && !item.attendanceId && (
                            <button
                              type="button"
                              onClick={() => handleRemoveAdded(item.enrollmentId)}
                              aria-label={`Remove ${item.studentName} from this attendance`}
                              title="Remove from list"
                              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                        <div className="mt-1 text-xs text-slate-400">{item.studentCode}</div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-slate-700">{item.activityName}</div>
                        <div className="mt-1 text-xs text-slate-400">{item.activityCode}</div>
                      </td>

                      {isAdmin && (
                        <td className="px-4 py-3 align-top text-sm text-slate-700">
                          Rs. {Number(item.sessionFee || 0).toLocaleString("en-IN")}
                        </td>
                      )}

                      <td className="px-4 py-3 align-top">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => handleStatusToggle(item.enrollmentId, "Present")}
                            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                              item.status === "Present"
                                ? "bg-emerald-600 text-white"
                                : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                            }`}
                          >
                            <CheckCircle2 size={14} />
                            Present
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStatusToggle(item.enrollmentId, "Absent")}
                            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                              item.status === "Absent"
                                ? "bg-rose-600 text-white"
                                : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                            }`}
                          >
                            <UserX size={14} />
                            Absent
                          </button>
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <input
                          type="text"
                          value={item.notes ?? ""}
                          onChange={(event) => handleNotesChange(item.enrollmentId, event.target.value)}
                          placeholder="Add note"
                          className="ui-field h-10 w-full min-w-[180px] px-3 text-slate-900 outline-none transition focus:border-brand-600 focus:ring-2 focus:ring-slate-200"
                        />
                      </td>
                    </tr>
                  )}</PaginatedList>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="ui-surface flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="text-sm text-slate-500">
          {saveSuccess ? (
            <span className="font-medium text-emerald-600">{saveSuccess}</span>
          ) : (
            <span>Present students will be billed automatically from session fee.</span>
          )}
        </div>

        <button
          type="submit"
          disabled={roster.length === 0 || isSaving}
          className="ui-button inline-flex items-center justify-center gap-2 bg-brand-600 py-3 text-white shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSaving ? (
            <>
              <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" />
                <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeLinecap="round" />
              </svg>
              Saving...
            </>
          ) : (
            <>
              <Save size={16} />
              Save Attendance
            </>
          )}
        </button>
      </div>

      <AddStudentsDialog
        open={isAddDialogOpen}
        activityName={activityName}
        sessionDate={sessionDate}
        students={addableStudents}
        rosterStudentIds={rosterStudentIds}
        isLoading={isLoadingStudents}
        onAdd={(selected) => void handleAddStudents(selected)}
        onClose={() => setIsAddDialogOpen(false)}
      />
    </SafeForm>
  );
}
