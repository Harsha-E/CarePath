/**
 * Reusable Lenis smooth-scroll hook for window scroll (Auth) and
 * inner scroll containers (portal .content), honoring prefers-reduced-motion
 * and never hijacking wheel events inside the interactive 2.5D/2D canvas.
 */

import { useEffect, useRef, type RefObject } from "react";
import Lenis from "lenis";

export function useLenis(
  wrapperRef?: RefObject<HTMLElement | null>,
  contentRef?: RefObject<HTMLElement | null>,
  resetKey?: string
) {
  const lenisRef = useRef<Lenis | null>(null);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    const wrapper = wrapperRef?.current ?? undefined;
    const content = contentRef?.current ?? undefined;
    // Only bind inner-container Lenis when wrapper and content are distinct DOM nodes.
    if (wrapperRef && (!wrapper || !content || wrapper === content)) {
      return;
    }

    const lenis = new Lenis({
      ...(wrapper && content ? { wrapper, content } : {}),
      duration: 1.0,
      smoothWheel: true,
      wheelMultiplier: 0.95,
      prevent: (node: HTMLElement) => Boolean(node.closest?.(".canvas-frame")),
    });
    lenisRef.current = lenis;

    let rafId = 0;
    const raf = (time: number) => {
      lenis.raf(time);
      rafId = requestAnimationFrame(raf);
    };
    rafId = requestAnimationFrame(raf);

    return () => {
      cancelAnimationFrame(rafId);
      lenis.destroy();
      lenisRef.current = null;
    };
  }, [wrapperRef, contentRef]);

  useEffect(() => {
    if (!resetKey) return;
    if (lenisRef.current) {
      lenisRef.current.scrollTo(0, { immediate: true });
    } else if (wrapperRef?.current) {
      wrapperRef.current.scrollTop = 0;
    }
  }, [resetKey, wrapperRef]);
}
