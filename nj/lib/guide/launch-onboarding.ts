/** localStorage del aviso "Novedades de la web" (HomeLaunchOnboarding). */

export const LAUNCH_DISMISS_KEY = "fyl-nj-launch-onboarding-dismissed-v1";
export const LAUNCH_VIEW_COUNT_KEY = "fyl-nj-launch-onboarding-view-count-v1";
/** Aperturas automáticas máximas para invitadas (sin sesión). */
export const LAUNCH_MAX_AUTO_VIEWS = 3;

export function readLaunchOnboardingViews(): number {
  if (typeof window === "undefined") return 0;
  try {
    const views = Number(window.localStorage.getItem(LAUNCH_VIEW_COUNT_KEY) ?? "0");
    return Number.isFinite(views) && views > 0 ? views : 0;
  } catch {
    return 0;
  }
}

export function isLaunchOnboardingDismissed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(LAUNCH_DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

/** ¿Puede abrirse solo al entrar? (sin ?novedades=1). */
export function canAutoOpenLaunchOnboarding(): boolean {
  if (typeof window === "undefined") return false;
  if (isLaunchOnboardingDismissed()) return false;
  return readLaunchOnboardingViews() < LAUNCH_MAX_AUTO_VIEWS;
}

export function markLaunchOnboardingDismissed(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAUNCH_DISMISS_KEY, "1");
  } catch {
    /* private mode */
  }
}

export function incrementLaunchOnboardingViews(): void {
  if (typeof window === "undefined") return;
  try {
    const current = readLaunchOnboardingViews();
    window.localStorage.setItem(LAUNCH_VIEW_COUNT_KEY, String(current + 1));
  } catch {
    /* private mode */
  }
}
