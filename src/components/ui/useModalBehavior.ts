import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalBehaviorOptions {
  /** Whether the dialog is currently mounted/visible. Defaults to true. */
  open?: boolean;
  onClose: () => void;
  dialogRef: RefObject<HTMLElement | null>;
  /** Element focused on open; defaults to the first focusable descendant. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Fallback opener selector when focus was on `body` before opening. */
  openerFallbackSelector?: string;
  /** Lock document scrolling while open. Defaults to true. */
  lockBodyScroll?: boolean;
  /** Skip descendants marked `aria-hidden="true"` when moving focus. */
  filterAriaHidden?: boolean;
}

/**
 * Shared modal behavior: focus entry and restoration, Tab focus trap, Escape
 * to close and optional body scroll locking.
 *
 * `onClose` is read through a ref so a parent passing a fresh callback each
 * render does not tear down and re-run the effect while the dialog is open.
 */
export function useModalBehavior({
  open = true,
  onClose,
  dialogRef,
  initialFocusRef,
  openerFallbackSelector,
  lockBodyScroll = true,
  filterAriaHidden = false,
}: ModalBehaviorOptions): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;

    const active = document.activeElement;
    const opener =
      active instanceof HTMLElement && active !== document.body
        ? active
        : openerFallbackSelector
          ? document.querySelector<HTMLElement>(openerFallbackSelector)
          : null;

    const focusableElements = () =>
      Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []
      ).filter(
        (element) =>
          !filterAriaHidden || element.getAttribute('aria-hidden') !== 'true'
      );

    const focusTarget = initialFocusRef?.current ?? focusableElements()[0];
    focusTarget?.focus({ preventScroll: true });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const elements = focusableElements();
      if (elements.length === 0) {
        event.preventDefault();
        return;
      }
      const first = elements[0];
      const last = elements[elements.length - 1];
      const current = document.activeElement;
      const outside = !dialogRef.current?.contains(current);
      if (event.shiftKey && (current === first || outside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || outside)) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    if (lockBodyScroll) document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (lockBodyScroll) document.body.style.overflow = previousOverflow;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [
    open,
    dialogRef,
    initialFocusRef,
    openerFallbackSelector,
    lockBodyScroll,
    filterAriaHidden,
  ]);
}
