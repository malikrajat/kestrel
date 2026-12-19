import { t } from "@/i18n";

/** Keyboard-accessible skip targets visible only when focused (first Tab stop). */
export function SkipLinks() {
  const focusTarget = (id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest" });
  };
  const linkClasses =
    "pointer-events-auto -translate-y-16 rounded-[var(--radius-md)] bg-[var(--accent)] px-3 py-1.5 text-[length:var(--text-sm)] font-medium text-[var(--accent-on)] shadow-[var(--shadow-md)] transition-transform focus:translate-y-0";
  return (
    <div className="pointer-events-none fixed left-2 top-2 z-[var(--z-tooltip)] flex gap-2">
      <button type="button" onClick={() => focusTarget("sidebar")} className={linkClasses}>
        {t("shell.skipToSidebar")}
      </button>
      <button type="button" onClick={() => focusTarget("main-content")} className={linkClasses}>
        {t("shell.skipToContent")}
      </button>
    </div>
  );
}
