import { useSyncExternalStore } from "react";

export interface Toast { id: number; text: string; kind: "info" | "error" }
let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function toast(text: string, kind: Toast["kind"] = "info") {
  const t = { id: nextId++, text, kind };
  toasts = [...toasts, t];
  emit();
  setTimeout(() => dismiss(t.id), kind === "error" ? 6000 : 3500);
}
export function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}
export const useToasts = () =>
  useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => toasts);
