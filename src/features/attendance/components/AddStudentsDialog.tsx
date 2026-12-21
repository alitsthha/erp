import { Loader2, Search, UserPlus, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

export interface AddableStudent {
  id: string;
  fullName: string;
  studentCode: string;
  /** True when the student already has an enrollment in the selected activity. */
  enrolled: boolean;
}

interface AddStudentsDialogProps {
  open: boolean;
  activityName: string;
  sessionDate: string;
  students: AddableStudent[];
  /** Students already on the roster; they are shown but cannot be selected again. */
  rosterStudentIds: Set<string>;
  isLoading?: boolean;
  onAdd: (students: AddableStudent[]) => void;
  onClose: () => void;
}

export default function AddStudentsDialog({
  open,
  activityName,
  sessionDate,
  students,
  rosterStudentIds,
  isLoading = false,
  onAdd,
  onClose,
}: AddStudentsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && !dialog?.open) {
      setSearchTerm("");
      setSelectedIds(new Set());
      dialog?.showModal();
    }
    if (!open && dialog?.open) dialog.close();
  }, [open]);

  const visibleStudents = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return students.filter((student) =>
      !term ||
      student.fullName.toLowerCase().includes(term) ||
      student.studentCode.toLowerCase().includes(term)
    );
  }, [students, searchTerm]);

  const selectableVisible = visibleStudents.filter((student) => !rosterStudentIds.has(student.id));
  const allVisibleSelected = selectableVisible.length > 0 && selectableVisible.every((student) => selectedIds.has(student.id));

  const toggle = (studentId: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(studentId)) next.delete(studentId);
      else next.add(studentId);
      return next;
    });
  };

  const toggleAllVisible = () => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      selectableVisible.forEach((student) => {
        if (allVisibleSelected) next.delete(student.id);
        else next.add(student.id);
      });
      return next;
    });
  };

  const handleAdd = () => {
    onAdd(students.filter((student) => selectedIds.has(student.id)));
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="fixed inset-0 m-auto flex max-h-[85vh] w-[calc(100%_-_2rem)] max-w-2xl flex-col rounded-xl border border-slate-200 bg-white p-0 shadow-2xl backdrop:bg-slate-950/40 [&:not([open])]:hidden"
    >
      <div className="flex items-start gap-3 border-b border-slate-100 p-5">
        <div className="rounded-full bg-brand-50 p-2 text-brand-600"><UserPlus size={20} /></div>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="ui-section-title">Add students to attendance</h2>
          <p className="mt-1 text-sm text-slate-500">
            {activityName} · {sessionDate}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close add students dialog" className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X size={18} /></button>
      </div>

      <div className="flex flex-col gap-3 border-b border-slate-100 p-5 sm:flex-row sm:items-center">
        <div className="relative w-full">
          <Search className="ui-field-icon h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            placeholder="Search student name or code"
            className="ui-field w-full bg-slate-50 ui-field-leading pr-4 text-slate-900 outline-none transition focus:border-brand-600 focus:bg-white focus:ring-2 focus:ring-slate-200"
          />
        </div>
        <label className="inline-flex shrink-0 items-center gap-2 text-sm font-medium text-slate-700">
          <input type="checkbox" checked={allVisibleSelected} disabled={selectableVisible.length === 0} onChange={toggleAllVisible} className="h-4 w-4" />
          Select all shown
        </label>
      </div>

      <div className="min-h-[12rem] flex-1 overflow-y-auto">
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-slate-500">
            <Loader2 size={16} className="animate-spin" /> Loading students...
          </div>
        ) : visibleStudents.length === 0 ? (
          <p className="p-10 text-center text-sm text-slate-500">No students found.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {visibleStudents.map((student) => {
              const onRoster = rosterStudentIds.has(student.id);
              return (
                <li key={student.id}>
                  <label className={`flex items-center gap-3 px-5 py-3 ${onRoster ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-slate-50"}`}>
                    <input
                      type="checkbox"
                      checked={onRoster || selectedIds.has(student.id)}
                      disabled={onRoster}
                      onChange={() => toggle(student.id)}
                      className="h-4 w-4"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-slate-900">{student.fullName}</div>
                      <div className="text-xs text-slate-400">{student.studentCode}</div>
                    </div>
                    {onRoster ? (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">Already listed</span>
                    ) : !student.enrolled ? (
                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-700">Not enrolled</span>
                    ) : null}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex flex-col-reverse gap-2 border-t border-slate-100 p-5 sm:flex-row sm:items-center sm:justify-between">
        <span className="text-sm text-slate-500">{selectedIds.size} selected</span>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <button type="button" onClick={onClose} className="ui-button border border-slate-300 py-2 text-slate-700 hover:bg-slate-50">Cancel</button>
          <button
            type="button"
            onClick={handleAdd}
            disabled={selectedIds.size === 0}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <UserPlus size={16} />
            Add {selectedIds.size > 0 ? selectedIds.size : ""} student{selectedIds.size === 1 ? "" : "s"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
