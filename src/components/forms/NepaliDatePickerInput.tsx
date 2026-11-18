import { useEffect, useId, useRef } from "react";
import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";
import NepaliDatePicker from "@zener/nepali-datepicker-react";
import "@zener/nepali-datepicker-react/index.css";
import "./nepali-date-picker.css";

type NepaliDatePickerInputProps = {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  disabled?: boolean;
  error?: string;
  className?: string;
  helperText?: string;
};

export default function NepaliDatePickerInput({
  label,
  value,
  onChange,
  required,
  disabled,
  error,
  className = "ui-field h-11 min-w-0 w-full border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus-within:border-brand-600 focus-within:ring-2 focus-within:ring-brand-100",
  helperText,
}: NepaliDatePickerInputProps) {
  const id = useId();
  const menuClassName = `erp-bs-datepicker-${id}`;
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const anchor = container.current?.querySelector("input")?.parentElement;
    if (!anchor) return;
    let menu: HTMLElement | null = null;
    let stopPositioning: (() => void) | undefined;

    // The picker portals to body but exposes neither a menu ref nor placement
    // options. Attach positioning only while this field's own menu is mounted.
    const syncMenu = () => {
      const nextMenu = document.getElementsByClassName(menuClassName)[0] as HTMLElement | undefined;
      if (nextMenu === menu || (!nextMenu && !menu)) return;
      stopPositioning?.();
      menu = nextMenu ?? null;
      if (!nextMenu) return;

      stopPositioning = autoUpdate(anchor, nextMenu, () => {
        void computePosition(anchor, nextMenu, {
          strategy: "fixed",
          placement: "bottom-start",
          middleware: [
            offset(6),
            flip({ padding: 8 }),
            shift({ padding: 8 }),
            size({
              padding: 8,
              apply({ availableWidth, availableHeight, elements }) {
                elements.floating.style.maxWidth = `${Math.max(0, availableWidth)}px`;
                elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`;
              },
            }),
          ],
        }).then(({ x, y }) => {
          if (menu !== nextMenu || !nextMenu.isConnected) return;
          Object.assign(nextMenu.style, { left: `${x}px`, top: `${y}px` });
          nextMenu.dataset.positioned = "true";
        });
      });
    };

    const observer = new MutationObserver(syncMenu);
    observer.observe(document.body, { childList: true });
    syncMenu();
    return () => {
      menu = null;
      observer.disconnect();
      stopPositioning?.();
    };
  }, [menuClassName]);

  // The library does not expose input attributes; keep labels and validation accessible.
  useEffect(() => {
    const input = container.current?.querySelector("input");
    if (!input) return;
    input.id = id;
    input.setAttribute("aria-label", label || "Select Nepali date");
    input.setAttribute("aria-required", String(Boolean(required)));
    input.setAttribute("aria-invalid", String(Boolean(error)));
    input.setAttribute("aria-describedby", [helperText && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" "));
  }, [id, label, required, error, helperText]);

  return (
    <div ref={container} className="min-w-0 w-full">
      {label && <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-700">{label}{required && <span className="text-red-500"> *</span>}</label>}
      <NepaliDatePicker
        type="BS"
        lang="en"
        format="YYYY-MM-DD"
        className={className}
        portalClassName={`erp-bs-datepicker-menu ${menuClassName} zener-font-sans`}
        value={value || null}
        onChange={(date) => onChange(date?.format("YYYY-MM-DD", "en") ?? "")}
        placeholder="Select date"
        disabled={disabled}
      />
      {helperText && <p id={`${id}-help`} className="mt-1 text-xs text-slate-500">{helperText}</p>}
      {error && <p id={`${id}-error`} className="mt-1 text-xs font-medium text-red-500">{error}</p>}
    </div>
  );
}
