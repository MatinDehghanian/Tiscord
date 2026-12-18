import { Check, ChevronDown, X } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AnchoredPopup } from "./AnchoredPopup";
import { getFocusableElements, handleTrapKeyDown } from "../lib/a11y";
import { createPortal } from "react-dom";

export function Spinner({ size = 16 }: { size?: number }) {
  return <span className="ui-spin" style={{ width: size, height: size }} aria-hidden="true" />;
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  icon?: ReactNode;
  block?: boolean;
}

export function Button({
  variant = "secondary",
  size = "md",
  loading,
  icon,
  block,
  children,
  className = "",
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  const iconOnly = !children && !!icon;
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={[
        "ui-btn",
        `ui-btn-${variant}`,
        `ui-btn-${size}`,
        iconOnly ? "ui-btn-icon" : "",
        block ? "ui-btn-block" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...rest}
    >
      {loading ? <Spinner size={size === "lg" ? 16 : 14} /> : icon}
      {children && <span>{children}</span>}
    </button>
  );
}

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  icon?: ReactNode;
  onValueChange?: (value: string) => void;
  size?: "md" | "lg";
}

export function Input({ icon, onValueChange, onChange, size = "md", className = "", ...rest }: InputProps) {
  return (
    <div className={`ui-input-wrap ui-input-${size} ${className}`}>
      {icon && <span className="ui-input-icon" aria-hidden="true">{icon}</span>}
      <input
        className="ui-input"
        onChange={(e) => {
          onValueChange?.(e.target.value);
          onChange?.(e);
        }}
        {...rest}
      />
    </div>
  );
}

export function Switch({
  checked,
  disabled,
  onCheckedChange,
  "aria-label": ariaLabel,
}: {
  disabled?: boolean;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  "aria-label": string;
}) {
  return (
    <button
      type="button"
      role="switch"
      disabled={disabled}
      aria-checked={checked}
      aria-label={ariaLabel}
      className={"ui-switch" + (checked ? " on" : "")}
      onClick={() => onCheckedChange(!checked)}
    >
      <span className="ui-switch-thumb" />
    </button>
  );
}

export function LimitSlider({ id, min, max, value, onValueChange, zeroLabel }: {
  id: string; min: number; max: number; value: string;
  onValueChange: (value: string) => void; zeroLabel?: string;
}) {
  const n = Math.min(max, Math.max(min, Number(value) || 0));
  const label = n === 0 && zeroLabel ? zeroLabel : String(n);
  return (
    <div className="limit-slider">
      <input id={id} type="range" className="ui-slider" min={min} max={max} value={n}
        aria-valuetext={label} onChange={e => onValueChange(e.target.value)}
        style={{ "--pct": (n - min) * 100 / (max - min) + "%" } as React.CSSProperties} />
      <output htmlFor={id}>{label}</output>
    </div>
  );
}

export function Slider({
  value,
  min = 0,
  max = 100,
  onValueChange,
  "aria-label": ariaLabel,
}: {
  value: number;
  min?: number;
  max?: number;
  onValueChange: (value: number) => void;
  "aria-label": string;
}) {
  const pct = max === min ? 0 : Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
  return (
    <input
      type="range"
      className="ui-slider"
      aria-label={ariaLabel}
      min={min}
      max={max}
      value={value}
      style={{ ["--pct" as string]: `${pct}%` }}
      onChange={(e) => onValueChange(Number(e.target.value))}
    />
  );
}

export interface SelectItem {
  value: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
}

export function Select({
  value,
  items,
  onValueChange,
  "aria-label": ariaLabel,
  placeholder = "Select…",
  disabled,
}: {
  value: string;
  items: SelectItem[];
  onValueChange: (value: string) => void;
  "aria-label": string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [coords, setCoords] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    width: number;
    maxHeight: number;
    flipped: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const selectedIdx = items.findIndex((it) => it.value === value);
  const selected = selectedIdx >= 0 ? items[selectedIdx] : items[0];

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 10;
    const spaceBelow = window.innerHeight - rect.bottom - pad;
    const spaceAbove = rect.top - pad;
    const estHeight = Math.min(264, Math.max(48, items.length * 38 + 12));
    const flipped = spaceBelow < Math.min(180, estHeight) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(0, Math.min(264, (flipped ? spaceAbove : spaceBelow) - 6));
    const width = Math.min(Math.max(rect.width, 160), window.innerWidth - pad * 2);
    const left = Math.min(Math.max(pad, rect.left), Math.max(pad, window.innerWidth - width - pad));
    setCoords(
      flipped
        ? { left, bottom: window.innerHeight - rect.top + 6, width, maxHeight, flipped: true }
        : { left, top: rect.bottom + 6, width, maxHeight, flipped: false },
    );
  }, [items.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
    setActiveIdx(selectedIdx >= 0 ? selectedIdx : 0);
  }, [open, selectedIdx, updatePos]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
      } else if (e.key === "Home") {
        e.preventDefault();
        setActiveIdx(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setActiveIdx(Math.max(0, items.length - 1));
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const pick = items[activeIdx];
        if (pick) onValueChange(pick.value);
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onViewport = () => updatePos();
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onViewport);
    window.addEventListener("scroll", onViewport, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onViewport);
      window.removeEventListener("scroll", onViewport, true);
    };
  }, [activeIdx, items, onValueChange, open, updatePos]);

  // Keep keyboard-focused option scrolled into view.
  useEffect(() => {
    if (!open || !popRef.current) return;
    const opt = popRef.current.querySelector<HTMLElement>(`[data-opt-idx="${activeIdx}"]`);
    opt?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        title={selected?.label ?? placeholder}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        className={"ui-select-trigger" + (open ? " open" : "")}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="ui-select-val">
          {selected?.icon && <span className="ui-select-ico">{selected.icon}</span>}
          <span className="ui-select-text">{selected ? selected.label : placeholder}</span>
        </span>
        <ChevronDown size={15} strokeWidth={2} className="ui-select-chev" aria-hidden="true" />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={popRef}
            className={"ui-select-pop" + (coords.flipped ? " flipped" : "")}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              left: coords.left,
              top: coords.top,
              bottom: coords.bottom,
              width: coords.width,
              maxHeight: coords.maxHeight,
            }}
          >
            {items.length === 0 ? (
              <div className="ui-select-empty">No options</div>
            ) : (
              items.map((it, idx) => {
                const isSelected = it.value === value;
                const isActive = idx === activeIdx;
                return (
                  <button
                    key={it.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-opt-idx={idx}
                    className={
                      "ui-select-opt" +
                      (isSelected ? " selected" : "") +
                      (isActive ? " active" : "")
                    }
                    onMouseEnter={() => setActiveIdx(idx)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      onValueChange(it.value);
                      setOpen(false);
                      triggerRef.current?.focus();
                    }}
                  >
                    {it.icon && <span className="ui-select-ico">{it.icon}</span>}
                    <span className="ui-select-opt-body">
                      <span className="ui-select-opt-label">{it.label}</span>
                      {it.hint && <small className="ui-select-opt-hint">{it.hint}</small>}
                    </span>
                    {isSelected && <Check size={14} strokeWidth={2.4} className="ui-select-check" aria-hidden="true" />}
                  </button>
                );
              })
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

export function Segmented({
  value,
  items,
  onValueChange,
  "aria-label": ariaLabel,
  block,
}: {
  value: string;
  items: { value: string; label: string }[];
  onValueChange: (value: string) => void;
  "aria-label": string;
  block?: boolean;
}) {
  const selectedIndex = items.findIndex(it => it.value === value);
  return (
    <div className={"ui-seg" + (block ? " block" : "")} role="tablist" aria-label={ariaLabel}>
      {items.map((it, index) => (
        <button
          key={it.value}
          type="button"
          role="tab"
          aria-selected={value === it.value}
          tabIndex={index === Math.max(0, selectedIndex) ? 0 : -1}
          className={"ui-seg-item" + (value === it.value ? " active" : "")}
          onClick={() => onValueChange(it.value)}
          onKeyDown={(e) => {
            if (e.altKey || e.ctrlKey || e.metaKey) return;
            let next: number;
            switch (e.key) {
              case "ArrowLeft": next = (index + items.length - 1) % items.length; break;
              case "ArrowRight": next = (index + 1) % items.length; break;
              case "Home": next = 0; break;
              case "End": next = items.length - 1; break;
              default: return;
            }
            e.preventDefault();
            e.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
            if (next !== index) onValueChange(items[next].value);
          }}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

export function Progress({ value, max = 100, "aria-label": ariaLabel }: { value: number; max?: number; "aria-label": string }) {
  const pct = Math.min(100, Math.max(0, (value / max) * 100));
  return (
    <div className="ui-progress" role="progressbar" aria-label={ariaLabel} aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
      <div className="ui-progress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  size = "md",
  dismissible = true,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  size?: "sm" | "md" | "lg";
  dismissible?: boolean;
  children: ReactNode;
}) {
  const backdrop = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);
  onCloseRef.current = onClose;
  dismissibleRef.current = dismissible;

  useEffect(() => {
    if (!open) return;
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = backdrop.current;
    if (container) {
      const first = getFocusableElements(container)[0];
      if (first && !container.contains(document.activeElement)) {
        first.focus();
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !backdrop.current) return;
      const dialogs = document.querySelectorAll(".ui-backdrop, .lightbox, .mini-profile");
      if (dialogs[dialogs.length - 1] !== backdrop.current) return;
      handleTrapKeyDown(e, backdrop.current, dismissibleRef.current ? () => onCloseRef.current() : undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const prev = previousFocus.current;
      if (prev && document.contains(prev)) {
        prev.focus();
      }
    };
  }, [open]);

  if (!open) return null;
  return (
    <div
      ref={backdrop}
      className="ui-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (dismissible && e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`ui-modal ui-modal-${size}`}>
        {title && (
          <div className="ui-modal-head">
            <h3>{title}</h3>
            {dismissible && (
              <button type="button" className="ui-close" aria-label="Close" onClick={onClose}>
                <X size={16} strokeWidth={2} />
              </button>
            )}
          </div>
        )}
        <div className="ui-modal-body">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  dismissible = true,
  actions,
}: {
  open: boolean;
  onClose?: () => void;
  title: string;
  description?: string;
  dismissible?: boolean;
  actions: ReactNode;
}) {
  return (
    <Modal open={open} onClose={() => onClose?.()} title={title} size="sm" dismissible={dismissible}>
      {description && <p className="ui-dialog-desc">{description}</p>}
      <div className="ui-dialog-actions">{actions}</div>
    </Modal>
  );
}

export type MenuItem =
  | { label: string; icon?: ReactNode; destructive?: boolean; onSelect: () => void }
  | "separator";

export function DropdownMenu({
  trigger,
  items,
  align = "end",
}: {
  trigger: ReactNode;
  items: MenuItem[];
  align?: "start" | "end";
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  return (
    <div className={"ui-menu-root" + (anchor ? " open" : "")}>
      <span className="ui-menu-trigger" onClick={e => {
        e.stopPropagation();
        setAnchor(anchor ? null : e.currentTarget.querySelector("button") ?? e.currentTarget);
      }}>{trigger}</span>
      {anchor && (
        <AnchoredPopup anchor={anchor} align={align} className="ui-menu" dismiss={() => setAnchor(null)}>
          {items.map((it, idx) =>
            it === "separator" ? (
              <div key={idx} className="ui-menu-sep" role="separator" />
            ) : (
              <button
                key={idx}
                type="button"
                role="menuitem"
                className={"ui-menu-item" + (it.destructive ? " danger" : "")}
                onClick={(e) => {
                  e.stopPropagation();
                  setAnchor(null);
                  it.onSelect();
                }}
              >
                {it.icon}
                <span>{it.label}</span>
              </button>
            ),
          )}
        </AnchoredPopup>
      )}
    </div>
  );
}
