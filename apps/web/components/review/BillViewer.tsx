'use client';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Download, Maximize2, Minus, Plus } from 'lucide-react';
import { FieldBox } from '@pow/core';
import { useEffect, useRef, useState } from 'react';

/**
 * Original bill pages with zoom and page switching. The highlighted box shows where the focused field was read.
 * Pinch-zoom: the page image sits in a scrollable box, so the zoom buttons or a two-finger pinch on the image both work.
 */
export function BillViewer({
  fileId,
  pages,
  box,
  onDownload,
  compact,
}: {
  fileId: string;
  pages: number[];
  box?: FieldBox | null;
  onDownload?: () => void;
  compact?: boolean;
}) {
  const [idx, setIdx] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [loaded, setLoaded] = useState<Record<number, boolean>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const pinch = useRef<{ d: number; z: number } | null>(null);
  const page = pages[idx] ?? 1;

  // jump to the page of the focused field and scroll the box into view
  useEffect(() => {
    if (!box) return;
    const i = pages.indexOf(box.page);
    if (i >= 0 && i !== idx) setIdx(i);
    const z = Math.max(zoom, 1.6);
    if (z !== zoom) setZoom(z);
    requestAnimationFrame(() => {
      const el = scroller.current;
      if (!el) return;
      const w = el.scrollWidth;
      const h = el.scrollHeight;
      el.scrollTo({ left: Math.max(0, box.x0 * w - el.clientWidth * 0.2), top: Math.max(0, box.y0 * h - el.clientHeight * 0.35), behavior: 'smooth' });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box?.page, box?.x0, box?.y0]);

  const showBox = box && box.page === page;
  return (
    <div className={clsx('flex flex-col overflow-hidden rounded-xl border border-line bg-navy-50/40', compact ? 'h-[38vh]' : 'h-[calc(100vh-150px)]')}>
      <div className="flex items-center gap-1 border-b border-line bg-white px-2 py-1">
        <button aria-label="Previous page" disabled={idx === 0} className="rounded-md p-2 disabled:opacity-30" onClick={() => setIdx(idx - 1)}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="text-xs tabular-nums text-ink-muted">
          Page {page} {pages.length > 1 && `(${idx + 1} of ${pages.length})`}
        </span>
        <button aria-label="Next page" disabled={idx >= pages.length - 1} className="rounded-md p-2 disabled:opacity-30" onClick={() => setIdx(idx + 1)}>
          <ChevronRight className="h-4 w-4" />
        </button>
        <div className="ml-auto flex items-center gap-1">
          <button aria-label="Zoom out" className="rounded-md p-2" onClick={() => setZoom((z) => Math.max(1, +(z - 0.4).toFixed(1)))}>
            <Minus className="h-4 w-4" />
          </button>
          <span className="w-10 text-center text-xs tabular-nums text-ink-muted">{Math.round(zoom * 100)}%</span>
          <button aria-label="Zoom in" className="rounded-md p-2" onClick={() => setZoom((z) => Math.min(4, +(z + 0.4).toFixed(1)))}>
            <Plus className="h-4 w-4" />
          </button>
          <button aria-label="Fit to width" className="rounded-md p-2" onClick={() => setZoom(1)}>
            <Maximize2 className="h-4 w-4" />
          </button>
          {onDownload && (
            <button aria-label="Download original file" className="rounded-md p-2" onClick={onDownload}>
              <Download className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
      <div
        ref={scroller}
        className="relative flex-1 overflow-auto"
        style={{ touchAction: 'pan-x pan-y' }}
        onDoubleClick={() => setZoom((z) => (z > 1 ? 1 : 2))}
        onTouchStart={(e) => {
          if (e.touches.length === 2) {
            const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
            pinch.current = { d, z: zoom };
          }
        }}
        onTouchMove={(e) => {
          if (e.touches.length === 2 && pinch.current) {
            const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
            setZoom(Math.min(4, Math.max(1, +(pinch.current.z * (d / pinch.current.d)).toFixed(2))));
          }
        }}
        onTouchEnd={() => (pinch.current = null)}
      >
        <div className="relative mx-auto" style={{ width: `${zoom * 100}%` }}>
          {!loaded[page] && <div className="skeleton aspect-[1/1.414] w-full" />}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={page}
            src={`/api/files/${fileId}/pages/${page}?dpi=${zoom > 1.8 ? 220 : 150}`}
            alt={`Bill page ${page}`}
            className={clsx('block w-full select-none bg-white', !loaded[page] && 'absolute inset-0 opacity-0')}
            onLoad={() => setLoaded((l) => ({ ...l, [page]: true }))}
            draggable={false}
          />
          {showBox && (
            <div
              aria-hidden
              className="pointer-events-none absolute rounded-sm border-2 border-attention bg-attention/15 shadow-[0_0_0_9999px_rgba(15,30,60,0.12)] transition-all"
              style={{
                left: `${box.x0 * 100 - 0.4}%`,
                top: `${box.y0 * 100 - 0.3}%`,
                width: `${(box.x1 - box.x0) * 100 + 0.8}%`,
                height: `${(box.y1 - box.y0) * 100 + 0.6}%`,
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
