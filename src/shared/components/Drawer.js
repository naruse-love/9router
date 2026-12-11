"use client";

import { useRef } from "react";
import { cn } from "@/shared/utils/cn";
import { useDialogBehavior } from "./Modal";

export default function Drawer({
  isOpen,
  onClose,
  title,
  children,
  width = "md",
  className
}) {
  const panelRef = useRef(null);
  const widths = {
    sm: "sm:max-w-[400px]",
    md: "sm:max-w-[500px]",
    lg: "sm:max-w-[600px]",
    xl: "sm:max-w-[800px]",
    full: "max-w-full",
  };

  useDialogBehavior({ isOpen, onClose, panelRef });

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50">
      {/* Overlay */}
      <div
        className="absolute inset-0 lg-scrim fade-in cursor-pointer"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Drawer panel */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title || "Panel"}
        tabIndex={-1}
        className={cn(
          "absolute right-0 top-0 h-full w-full lg-glass-strong flex flex-col",
          "max-w-full slide-in-right",
          "border-l border-border",
          "rounded-l-[28px] overflow-hidden",
          widths[width] || widths.md,
          className
        )}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 p-4 sm:p-6 border-b border-border flex-shrink-0">
          <div className="flex min-w-0 items-center gap-3">
            {title && (
              <h2 className="truncate text-base sm:text-lg font-semibold text-text-main">{title}</h2>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close panel"
            className="p-2 shrink-0 rounded-full text-text-muted hover:bg-white/45 dark:hover:bg-white/8 hover:text-text-main transition-colors"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 custom-scrollbar">
          {children}
        </div>
      </div>
    </div>
  );
}
