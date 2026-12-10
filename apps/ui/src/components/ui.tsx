import { X } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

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
  onCheckedChange,
  "aria-label": ariaLabel,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  "aria-label": string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      className={"ui-switch" + (checked ? " on" : "")}
      onClick={() => onCheckedChange(!checked)}
    >
      <span className="ui-switch-thumb" />
    </button>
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

export function Select({
  value,
  items,
  onValueChange,
  "aria-label": ariaLabel,
}: {
  value: string;
  items: { value: string; label: string }[];
  onValueChange: (value: string) => void;
  "aria-label": string;
}) {
  return (
    <select
      className="ui-select"
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {items.map((it) => (
        <option key={it.value} value={it.value}>
          {it.label}
        </option>
      ))}
    </select>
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
  return (
    <div className={"ui-seg" + (block ? " block" : "")} role="tablist" aria-label={ariaLabel}>
      {items.map((it) => (
        <button
          key={it.value}
          type="button"
          role="tab"
          aria-selected={value === it.value}
          className={"ui-seg-item" + (value === it.value ? " active" : "")}
          onClick={() => onValueChange(it.value)}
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
  useEffect(() => {
    if (!open || !dismissible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dismissible, onClose, open]);

  if (!open) return null;
  return (
    <div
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
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="ui-menu-root" ref={root}>
      <span className="ui-menu-trigger" onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}>{trigger}</span>
      {open && (
        <div className={`ui-menu ui-menu-${align}`} role="menu">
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
                  setOpen(false);
                  it.onSelect();
                }}
              >
                {it.icon}
                <span>{it.label}</span>
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
