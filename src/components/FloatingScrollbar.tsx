import React, { useEffect, useRef } from 'react';

interface FloatingScrollbarProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  topOffset?: number;
  bottomOffset?: number;
  rightOffset?: number;
}

/**
 * Floating auto-hiding vertical scrollbar overlay with no track/background bar.
 * Updates DOM geometry directly via refs/transforms for silky 60-120fps scrolling
 * with zero React re-renders.
 */
export const FloatingScrollbar: React.FC<FloatingScrollbarProps> = ({
  containerRef,
  topOffset = 4,
  bottomOffset = 4,
  rightOffset = 3,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const hoveringRef = useRef(false);
  const dragRef = useRef<{ startY: number; startScrollTop: number; maxScroll: number; maxThumbY: number } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!el || !track || !thumb) return;

    const show = () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      thumb.style.opacity = '1';
      thumb.style.pointerEvents = 'auto';
    };

    const scheduleHide = () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = window.setTimeout(() => {
        if (!dragRef.current && !hoveringRef.current) {
          thumb.style.opacity = '0';
          thumb.style.pointerEvents = 'none';
        }
      }, 850);
    };

    const syncThumb = () => {
      const sh = el.scrollHeight;
      const ch = el.clientHeight;
      const trackH = track.clientHeight;
      if (sh <= ch + 2 || trackH <= 0) {
        thumb.style.height = '0px';
        thumb.style.opacity = '0';
        thumb.style.pointerEvents = 'none';
        return false;
      }
      const ratio = ch / sh;
      const thumbH = Math.max(28, Math.min(trackH, trackH * ratio));
      const maxScroll = sh - ch;
      const maxThumbY = Math.max(1, trackH - thumbH);
      const y = (el.scrollTop / Math.max(1, maxScroll)) * maxThumbY;
      thumb.style.height = `${thumbH}px`;
      thumb.style.transform = `translate3d(0, ${y}px, 0)`;
      return true;
    };

    const onScroll = () => {
      if (syncThumb()) {
        show();
        scheduleHide();
      }
    };

    const onPointerEnter = () => {
      hoveringRef.current = true;
      if (syncThumb()) show();
    };
    const onPointerLeave = () => {
      hoveringRef.current = false;
      if (!dragRef.current) scheduleHide();
    };

    const onThumbDown = (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const sh = el.scrollHeight;
      const ch = el.clientHeight;
      const trackH = track.clientHeight;
      if (sh <= ch + 2) return;
      const thumbH = Math.max(28, Math.min(trackH, trackH * (ch / sh)));
      dragRef.current = {
        startY: e.clientY,
        startScrollTop: el.scrollTop,
        maxScroll: sh - ch,
        maxThumbY: Math.max(1, trackH - thumbH),
      };
      thumb.setPointerCapture(e.pointerId);
      show();
    };

    const onThumbMove = (e: PointerEvent) => {
      if (!dragRef.current) return;
      const dy = e.clientY - dragRef.current.startY;
      const scrollDelta = (dy / dragRef.current.maxThumbY) * dragRef.current.maxScroll;
      el.scrollTop = Math.max(0, Math.min(dragRef.current.maxScroll, dragRef.current.startScrollTop + scrollDelta));
    };

    const onThumbUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      scheduleHide();
    };

    // Initial geometry sync (stays hidden until scrolled or hovered)
    syncThumb();

    el.addEventListener('scroll', onScroll, { passive: true });
    track.addEventListener('pointerenter', onPointerEnter);
    track.addEventListener('pointerleave', onPointerLeave);
    thumb.addEventListener('pointerdown', onThumbDown);
    thumb.addEventListener('pointermove', onThumbMove);
    thumb.addEventListener('pointerup', onThumbUp);
    thumb.addEventListener('pointercancel', onThumbUp);

    const ro = new ResizeObserver(syncThumb);
    ro.observe(el);
    ro.observe(track);
    if (el.firstElementChild) ro.observe(el.firstElementChild);

    return () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
      el.removeEventListener('scroll', onScroll);
      track.removeEventListener('pointerenter', onPointerEnter);
      track.removeEventListener('pointerleave', onPointerLeave);
      thumb.removeEventListener('pointerdown', onThumbDown);
      thumb.removeEventListener('pointermove', onThumbMove);
      thumb.removeEventListener('pointerup', onThumbUp);
      thumb.removeEventListener('pointercancel', onThumbUp);
      ro.disconnect();
    };
  }, [containerRef]);

  return (
    <div
      ref={trackRef}
      aria-hidden="true"
      className="absolute z-30 w-2.5 flex justify-end pointer-events-none"
      style={{
        top: topOffset,
        bottom: bottomOffset,
        right: rightOffset,
      }}
    >
      <div
        ref={thumbRef}
        className="w-[5px] rounded-full cursor-pointer transition-opacity duration-200 ease-out"
        style={{
          height: 0,
          opacity: 0,
          pointerEvents: 'none',
          backgroundColor: 'var(--text-muted)',
          boxShadow: '0 0 0 1px rgba(0,0,0,0.18)',
        }}
      />
    </div>
  );
};
