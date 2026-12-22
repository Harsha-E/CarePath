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

    // Portal inner scroll containers (.content) use GPU-accelerated native scrolling
    // to avoid a permanent 60fps rAF loop competing with the WebGL 2.5D canvas.
    if (wrapperRef && contentRef) {
      return;
    }

    const wrapper = wrapperRef?.current ?? undefined;
    const content = contentRef?.current ?? undefined;

    const lenis = new Lenis({
      ...(wrapper && content ? { wrapper, content } : {}),
      duration: 0.9,
      smoothWheel: true,
      wheelMultiplier: 0.95,
      prevent: (node: HTMLElement) => Boolean(node.closest?.(".canvas-frame")),
    });
    lenisRef.current = lenis;

    let rafId = 0;
    let idleTimer = 0;
    const tick = (time: number) => {
      lenis.raf(time);
      rafId = requestAnimationFrame(tick);
    };
    const wake = () => {
      if (!rafId) rafId = requestAnimationFrame(tick);
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      }, 1200);
    };

    window.addEventListener("wheel", wake, { passive: true });
    window.addEventListener("touchmove", wake, { passive: true });
    window.addEventListener("scroll", wake, { passive: true });

    return () => {
      window.removeEventListener("wheel", wake);
      window.removeEventListener("touchmove", wake);
      window.removeEventListener("scroll", wake);
      window.clearTimeout(idleTimer);
      if (rafId) cancelAnimationFrame(rafId);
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
