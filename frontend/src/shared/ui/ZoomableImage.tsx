import { useCallback, useEffect, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { tr } from "@/shared/i18n";

const MIN = 1;
const MAX = 8;
const CLICK_ZOOM = 3;

type View = { scale: number; x: number; y: number };
const FIT: View = { scale: 1, x: 0, y: 0 };

/**
 * A screenshot that zooms into the point under the cursor or finger:
 * - mouse wheel zooms in and out at the cursor;
 * - a click (or double tap) zooms ×3 into that point, another click returns to the whole picture;
 * - when zoomed in, drag to move around;
 * - on a phone, pinch with two fingers;
 * - the +/− buttons zoom into the middle of what is shown, ↺ shows the whole picture again.
 */
export function ZoomableImage({ src, alt, className = "" }: { src: string; alt: string; className?: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(FIT);
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => { setView(FIT); }, [src]);

  // Keep the picture covering its box: no empty gaps at the edges when zoomed in
  const clamp = useCallback((v: View): View => {
    const box = boxRef.current;
    const scale = Math.min(MAX, Math.max(MIN, v.scale));
    if (!box || scale === 1) return { scale, x: 0, y: 0 };
    const w = box.clientWidth, h = box.clientHeight;
    const maxX = (w * scale - w) / 2, maxY = (h * scale - h) / 2;
    return { scale, x: Math.min(maxX, Math.max(-maxX, v.x)), y: Math.min(maxY, Math.max(-maxY, v.y)) };
  }, []);

  /** Zooms to `scale`, keeping the picture point under (clientX, clientY) where it is on screen. */
  const zoomAt = useCallback((scale: number, clientX: number, clientY: number) => {
    const box = boxRef.current;
    if (!box) return;
    const r = box.getBoundingClientRect();
    const px = clientX - (r.left + r.width / 2);
    const py = clientY - (r.top + r.height / 2);
    const v = viewRef.current;
    const next = Math.min(MAX, Math.max(MIN, scale));
    const k = next / v.scale;
    setView(clamp({ scale: next, x: px - (px - v.x) * k, y: py - (py - v.y) * k }));
  }, [clamp]);

  // Wheel: React's onWheel is passive, so the page would scroll too; listen directly.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0025);
      zoomAt(viewRef.current.scale * factor, e.clientX, e.clientY);
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // Pointers: one drags, two pinch. A press that barely moved counts as a click.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ moved: boolean; startDist: number; startScale: number; lastX: number; lastY: number }>({ moved: false, startDist: 0, startScale: 1, lastX: 0, lastY: 0 });

  const onPointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (pointers.current.size === 1) { g.moved = false; g.lastX = e.clientX; g.lastY = e.clientY; }
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      g.startDist = Math.hypot(a.x - b.x, a.y - b.y);
      g.startScale = viewRef.current.scale;
      g.moved = true;
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (g.startDist > 0) zoomAt(g.startScale * (dist / g.startDist), (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    const dx = e.clientX - g.lastX, dy = e.clientY - g.lastY;
    if (Math.abs(dx) + Math.abs(dy) > 3) g.moved = true;
    g.lastX = e.clientX; g.lastY = e.clientY;
    if (viewRef.current.scale > 1) setView(v => clamp({ ...v, x: v.x + dx, y: v.y + dy }));
  };

  const onPointerUp = (e: React.PointerEvent) => {
    e.stopPropagation();
    const wasSingle = pointers.current.size === 1;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (pointers.current.size === 1) {
      const [p] = [...pointers.current.values()];
      g.lastX = p.x; g.lastY = p.y;
    }
    if (wasSingle && !g.moved) {
      if (viewRef.current.scale > 1) setView(FIT);
      else zoomAt(CLICK_ZOOM, e.clientX, e.clientY);
    }
  };

  const step = (factor: number) => {
    const r = boxRef.current?.getBoundingClientRect();
    if (r) zoomAt(viewRef.current.scale * factor, r.left + r.width / 2, r.top + r.height / 2);
  };

  return (
    <div className="relative inline-block max-w-full" onClick={(e) => e.stopPropagation()}>
      <div
        ref={boxRef}
        className={`overflow-hidden select-none touch-none ${view.scale > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"} ${className}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          className="block max-w-full max-h-[inherit] object-contain pointer-events-none"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, transformOrigin: "center center", transition: pointers.current.size ? "none" : "transform 120ms ease-out" }}
        />
      </div>
      <div className="absolute bottom-2 right-2 flex items-center gap-1 rounded-lg bg-black/70 p-1 text-white">
        <button type="button" onClick={() => step(1 / 1.5)} disabled={view.scale <= MIN} title={tr("Zoom out")} className="p-1.5 rounded-md hover:bg-white/15 disabled:opacity-30"><Minus className="w-4 h-4" /></button>
        <span className="min-w-[3rem] text-center text-xs font-mono">×{view.scale.toFixed(1)}</span>
        <button type="button" onClick={() => step(1.5)} disabled={view.scale >= MAX} title={tr("Zoom in")} className="p-1.5 rounded-md hover:bg-white/15 disabled:opacity-30"><Plus className="w-4 h-4" /></button>
        <button type="button" onClick={() => setView(FIT)} disabled={view.scale === 1} title={tr("Whole picture")} className="p-1.5 rounded-md hover:bg-white/15 disabled:opacity-30"><RotateCcw className="w-4 h-4" /></button>
      </div>
    </div>
  );
}
