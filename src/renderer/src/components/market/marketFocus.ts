import { useLayoutEffect, useRef } from "react";

type Heading = { readonly current: HTMLElement | null };

/** Only for controls that never commit money. Forget the press if the person moved on. */
export function useFocusBack(working: boolean, replacement?: Heading) {
  const pressed = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const button = pressed.current;
    if (!button) return;
    const forget = () => { pressed.current = null; };
    if (working) {
      document.addEventListener("focusin", forget);
      document.addEventListener("pointerdown", forget);
      return () => {
        document.removeEventListener("focusin", forget);
        document.removeEventListener("pointerdown", forget);
      };
    }
    forget();
    const target = document.contains(button) ? button : replacement?.current;
    if (target && !target.closest("[hidden],[inert]") &&
        (!document.activeElement || document.activeElement === document.body)) target.focus({ preventScroll: true });
  }, [working, replacement]);
  return (event: { readonly currentTarget: HTMLElement }) => {
    pressed.current = document.activeElement === event.currentTarget ? event.currentTarget : null;
  };
}

/**
 * A payment can change even on the same button. Go back to its heading instead.
 * React detaches the old callback ref before disabling or removing the control.
 * Check after the commit, when the new heading and any deliberate focus are in place.
 */
export function focusOnLoss(heading: Heading, fallback?: Heading) {
  return (control: HTMLElement | null) => {
    if (!control) return;
    return () => {
      if (document.activeElement !== control) return;
      queueMicrotask(() => {
        const now = document.activeElement;
        if (now && now !== document.body && now !== control) return;
        if (document.contains(control) && !control.closest("[disabled],[inert]")) return;
        const target = heading.current ?? fallback?.current;
        if (target && !target.closest("[hidden],[inert]")) target.focus({ preventScroll: true });
      });
    };
  };
}
