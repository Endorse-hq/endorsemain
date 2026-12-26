/**
 * Blog images are shrunk in the browser and saved inside the post itself (as a data URL),
 * because the project has no Firebase Storage bucket. A Firestore document can hold 1 MiB,
 * so images are kept small and AdminBlog checks the whole post before saving.
 */
export const COVER_IMAGE = { maxWidth: 1200, maxBytes: 120 * 1024 };
export const INLINE_IMAGE = { maxWidth: 1000, maxBytes: 90 * 1024 };

/** Leaves room under Firestore's 1 MiB limit for field names and timestamps. */
export const MAX_POST_BYTES = 1000 * 1000;

/** True for a real picture; older posts store a background class such as "bg-blue-500/5" instead. */
export const isImageSrc = (value?: string) => /^(https?:\/\/|\/|data:image\/)/.test(value ?? "");

const loadImage = (file: File) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This image can't be opened. Please use a JPG, PNG or WebP file."));
    };
    img.src = url;
  });

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** Resizes and compresses an image until it fits, and returns it as a data URL. */
export const compressImage = async (file: File, { maxWidth, maxBytes }: { maxWidth: number; maxBytes: number }) => {
  if (!file.type.startsWith("image/")) throw new Error("Please choose an image file.");
  const img = await loadImage(file);
  if (!img.naturalWidth || !img.naturalHeight) throw new Error("This image can't be opened. Please use a JPG, PNG or WebP file.");

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Your browser couldn't process this image.");

  // Tall images are limited too, so a long screenshot doesn't stay huge.
  let scale = Math.min(1, maxWidth / img.naturalWidth, (maxWidth * 2) / img.naturalHeight);
  for (let attempt = 0; attempt < 8; attempt++, scale *= 0.8) {
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    // JPEG has no transparency, so see-through areas become white rather than black.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.85, 0.7, 0.55]) {
      let blob = await toBlob(canvas, "image/webp", quality);
      // Browsers that can't write WebP return a PNG instead.
      if (blob?.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", quality);
      if (blob && blob.size <= maxBytes) return toDataUrl(blob);
    }
  }
  throw new Error("This image is too detailed to shrink. Please try a smaller one.");
};
