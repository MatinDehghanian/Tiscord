import { RotateCcw, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button, Modal, Slider } from "./ui";

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

export function AvatarCropModal({
  file,
  busy,
  aspect = 1,
  shape,
  title,
  saveLabel,
  onClose,
  onApply,
}: {
  file: File | null;
  busy?: boolean;
  /** Width / Height ratio. 1 = square avatar/icon, 16/9 = wide banner. */
  aspect?: number;
  shape?: "circle" | "rounded" | "rect";
  title?: string;
  saveLabel?: string;
  onClose: () => void;
  onApply: (cropped: File) => Promise<void> | void;
}) {
  const isWide = aspect > 1.05;
  const viewW = isWide ? 384 : 280;
  const viewH = Math.round(viewW / aspect);
  const outW = isWide ? 960 : 512;
  const outH = Math.round(outW / aspect);
  const resolvedShape = shape ?? (isWide ? "rect" : "circle");

  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0); // 0, 90, 180, 270
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragStart = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    if (!file) {
      setImgUrl(null);
      setImgEl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setImgUrl(url);
    setZoom(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    const img = new Image();
    img.onload = () => setImgEl(img);
    img.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const metrics = useCallback(
    (z: number, rot: number) => {
      if (!imgEl) return { scale: 1, maxX: 0, maxY: 0 };
      const swapped = rot % 180 !== 0;
      const rw = swapped ? imgEl.naturalHeight : imgEl.naturalWidth;
      const rh = swapped ? imgEl.naturalWidth : imgEl.naturalHeight;
      const baseScale = Math.max(viewW / rw, viewH / rh);
      const scale = baseScale * z;
      const maxX = Math.max(0, (rw * scale - viewW) / 2);
      const maxY = Math.max(0, (rh * scale - viewH) / 2);
      return { scale, maxX, maxY };
    },
    [imgEl, viewH, viewW],
  );

  // Clamp offset whenever zoom or rotation changes.
  useEffect(() => {
    const { maxX, maxY } = metrics(zoom, rotation);
    setOffset((o) => {
      const nx = clamp(o.x, -maxX, maxX);
      const ny = clamp(o.y, -maxY, maxY);
      return nx === o.x && ny === o.y ? o : { x: nx, y: ny };
    });
  }, [metrics, rotation, zoom]);

  // Render live preview onto the canvas.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !imgEl) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = viewW * dpr;
    c.height = viewH * dpr;
    const ctx = c.getContext("2d");
    if (!ctx) return;

    const { scale } = metrics(zoom, rotation);
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, viewW, viewH);
    ctx.translate(viewW / 2 + offset.x, viewH / 2 + offset.y);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(imgEl, -imgEl.naturalWidth / 2, -imgEl.naturalHeight / 2);
    ctx.restore();
  }, [imgEl, metrics, offset, rotation, viewH, viewW, zoom]);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!imgEl) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStart.current = { px: e.clientX, py: e.clientY, ox: offset.x, oy: offset.y };
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragStart.current) return;
    const { maxX, maxY } = metrics(zoom, rotation);
    const nx = clamp(dragStart.current.ox + (e.clientX - dragStart.current.px), -maxX, maxX);
    const ny = clamp(dragStart.current.oy + (e.clientY - dragStart.current.py), -maxY, maxY);
    setOffset({ x: nx, y: ny });
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (dragStart.current) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      dragStart.current = null;
      setDragging(false);
    }
  }

  function onWheel(e: React.WheelEvent<HTMLDivElement>) {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.12 : -0.12;
    setZoom((z) => clamp(Math.round((z + delta) * 100) / 100, 1, 3.5));
  }

  function exportCropped() {
    if (!imgEl) return;
    const out = document.createElement("canvas");
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext("2d");
    if (!ctx) return;

    const { scale } = metrics(zoom, rotation);
    const ratio = outW / viewW;
    ctx.save();
    ctx.translate(outW / 2 + offset.x * ratio, outH / 2 + offset.y * ratio);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scale * ratio, scale * ratio);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(imgEl, -imgEl.naturalWidth / 2, -imgEl.naturalHeight / 2);
    ctx.restore();

    out.toBlob(
      (blob) => {
        if (!blob) return;
        const ext = blob.type === "image/webp" ? "webp" : "png";
        const fname = isWide ? `banner.${ext}` : `image.${ext}`;
        const cropped = new File([blob], fname, { type: blob.type });
        void onApply(cropped);
      },
      "image/webp",
      0.92,
    );
  }

  return (
    <Modal
      open={!!file && !!imgUrl}
      onClose={onClose}
      title={title ?? (isWide ? "Adjust & Crop Banner" : "Adjust & Crop Avatar")}
      size={isWide ? "md" : "sm"}
    >
      <div className="crop-body">
        <div
          className={"crop-stage" + (dragging ? " dragging" : "") + (isWide ? " wide" : "")}
          style={{ width: viewW, height: viewH }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onWheel}
        >
          <canvas ref={canvasRef} className="crop-canvas" />
          <div
            className={
              "crop-mask" +
              (resolvedShape === "rect" ? " rect" : resolvedShape === "rounded" ? " rounded" : "") +
              (dragging ? " grid" : "")
            }
            aria-hidden="true"
          />
        </div>

        <p className="crop-hint">Drag to reposition · Scroll or slide to zoom</p>

        <div className="crop-zoom">
          <ZoomOut size={15} strokeWidth={1.8} />
          <Slider
            aria-label="Image zoom"
            min={100}
            max={350}
            value={Math.round(zoom * 100)}
            onValueChange={(v) => setZoom(v / 100)}
          />
          <ZoomIn size={15} strokeWidth={1.8} />
        </div>

        <div className="crop-tools">
          <Button
            size="sm"
            variant="secondary"
            icon={<RotateCw size={14} strokeWidth={1.8} />}
            onClick={() => setRotation((r) => (r + 90) % 360)}
          >
            Rotate 90°
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<RotateCcw size={14} strokeWidth={1.8} />}
            onClick={() => { setZoom(1); setRotation(0); setOffset({ x: 0, y: 0 }); }}
          >
            Reset
          </Button>
        </div>

        <div className="ui-dialog-actions">
          <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!imgEl} onClick={exportCropped}>
            {saveLabel ?? (isWide ? "Save Banner" : "Save Avatar")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
