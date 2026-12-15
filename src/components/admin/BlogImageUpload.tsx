import { useEffect, useRef, useState } from "react";
import { prepareBlogImage } from "../../lib/blogImage";
import { describeBytes } from "../../lib/blogEditor";
import { adminUploadImage } from "../../services/blogService";

type Phase =
  | { kind: "idle" }
  | { kind: "preparing"; name: string }
  | { kind: "uploading"; name: string; progress: number; previewUrl: string }
  | { kind: "done"; message: string }
  | { kind: "error"; message: string };

type Props = {
  buttonLabel: string;
  onUploaded: (url: string) => void;
  onBusyChange: (busy: boolean) => void;
  disabled?: boolean;
  testId?: string;
};

// File picker that prepares (resizes), uploads with a progress bar, and
// reports success or a clear error. The parent decides what to do with the URL.
export default function BlogImageUpload({ buttonLabel, onUploaded, onBusyChange, disabled, testId }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const previewRef = useRef<string | null>(null);
  const busy = phase.kind === "preparing" || phase.kind === "uploading";

  useEffect(() => onBusyChange(busy), [busy, onBusyChange]);
  useEffect(
    () => () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    },
    []
  );

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setPhase({ kind: "preparing", name: file.name });
    try {
      const prepared = await prepareBlogImage(file);
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      previewRef.current = prepared.previewUrl;
      setPhase({ kind: "uploading", name: file.name, progress: 0, previewUrl: prepared.previewUrl });
      const uploaded = await adminUploadImage(prepared.blob, (progress) =>
        setPhase((p) => (p.kind === "uploading" ? { ...p, progress } : p))
      );
      onUploaded(uploaded.url);
      const resized =
        prepared.blob.size !== prepared.originalBytes
          ? ` (optimized from ${describeBytes(prepared.originalBytes)} to ${describeBytes(prepared.blob.size)}, ${prepared.width}×${prepared.height})`
          : "";
      setPhase({ kind: "done", message: `Uploaded "${file.name}"${resized}.` });
    } catch (err) {
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "Upload failed." });
    }
  }

  return (
    <div className="space-y-2" data-testid={testId}>
      <label
        className={`inline-flex cursor-pointer items-center rounded-full border border-[#172B3D]/30 px-3 py-1.5 text-[11px] font-semibold text-text-primary hover:border-brand-redSoft ${
          busy || disabled ? "pointer-events-none opacity-50" : ""
        }`}
      >
        {buttonLabel}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          onChange={handleFile}
          disabled={busy || disabled}
          aria-label={buttonLabel}
        />
      </label>

      {phase.kind === "preparing" && (
        <p className="text-[11px] text-text-muted" role="status">
          Preparing “{phase.name}”…
        </p>
      )}
      {phase.kind === "uploading" && (
        <div className="space-y-1" role="status">
          <img src={phase.previewUrl} alt="" className="h-20 w-32 rounded-md border border-[#172B3D]/15 object-cover" />
          <div
            className="h-2 w-full max-w-xs overflow-hidden rounded-full bg-[#172B3D]/10"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(phase.progress * 100)}
            aria-label="Upload progress"
          >
            <div className="h-full bg-brand-red transition-all" style={{ width: `${Math.round(phase.progress * 100)}%` }} />
          </div>
          <p className="text-[11px] text-text-muted">
            Uploading “{phase.name}”… {Math.round(phase.progress * 100)}%
          </p>
        </div>
      )}
      {phase.kind === "done" && (
        <p className="text-[11px] font-semibold text-green-700" role="status">
          ✓ {phase.message}
        </p>
      )}
      {phase.kind === "error" && (
        <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-[11px] text-red-700" role="alert">
          Upload failed: {phase.message}
        </p>
      )}
    </div>
  );
}
