// Browser-side image preparation for blog uploads: checks the type, resizes
// large photos to at most 1600px wide and re-encodes them (WebP, or JPEG where
// the browser can't encode WebP) so pages load quickly on phones.
import { ACCEPTED_IMAGE_TYPES, MAX_IMAGE_WIDTH, MAX_UPLOAD_BYTES, describeBytes, scaledSize } from "./blogEditor";

export type PreparedImage = {
  blob: Blob;
  width: number;
  height: number;
  originalBytes: number;
  previewUrl: string;
};

const KEEP_AS_IS_BYTES = 400 * 1024;

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

export async function prepareBlogImage(file: File): Promise<PreparedImage> {
  if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) {
    throw new Error(
      `"${file.name}" is not a JPEG, PNG or WebP image. iPhone HEIC photos need to be exported as JPEG first.`
    );
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`"${file.name}" couldn't be read as an image. It may be damaged.`);
  }

  const { width, height } = scaledSize(bitmap.width, bitmap.height, MAX_IMAGE_WIDTH);
  let blob: Blob = file;

  // Small, already-sized images are uploaded unchanged.
  if (width !== bitmap.width || file.size > KEEP_AS_IS_BYTES) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser can't resize images. Try a current version of Chrome, Edge or Safari.");
    ctx.drawImage(bitmap, 0, 0, width, height);
    let out = await canvasToBlob(canvas, "image/webp", 0.82);
    if (!out || out.type !== "image/webp") out = await canvasToBlob(canvas, "image/jpeg", 0.85);
    if (out && (width !== bitmap.width || out.size < file.size)) blob = out;
  }
  bitmap.close?.();

  if (blob.size > MAX_UPLOAD_BYTES) {
    throw new Error(`The image is still ${describeBytes(blob.size)} after resizing. The limit is 5 MB.`);
  }

  return { blob, width, height, originalBytes: file.size, previewUrl: URL.createObjectURL(blob) };
}
