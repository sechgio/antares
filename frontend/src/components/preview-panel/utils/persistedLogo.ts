import { fileToDataUrl } from "../../../utils/pdfAssets";

const PERSISTED_LOGO_MAX_EDGE = 900;
const PERSISTED_LOGO_QUALITY = 0.86;

export function loadPersistedLogo(
  key: string,
): { dataUrl: string; fileName: string } | null {
  const raw = localStorage.getItem(key);
  return raw === null ? null : parseLogo(raw);
}

function parseLogo(raw: string) {
  const logo = JSON.parse(raw);
  if (typeof logo?.dataUrl !== "string" || typeof logo.fileName !== "string") {
    throw new Error("El logo guardado tiene un formato desconocido.");
  }
  return logo;
}

export function savePersistedLogo(
  key: string,
  dataUrl: string,
  fileName: string,
): boolean {
  try {
    localStorage.setItem(key, JSON.stringify({ dataUrl, fileName }));
    return true;
  } catch {
    return false;
  }
}

export function clearPersistedLogo(key: string): void {
  localStorage.removeItem(key);
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("No se pudo procesar la imagen"));
    img.src = dataUrl;
  });
}

export async function compressLogoForStorage(file: File): Promise<string> {
  const original = await fileToDataUrl(file);
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") {
    return original;
  }

  try {
    const img = await loadImage(original);
    const maxEdge = Math.max(img.naturalWidth, img.naturalHeight);
    const scale =
      maxEdge > PERSISTED_LOGO_MAX_EDGE ? PERSISTED_LOGO_MAX_EDGE / maxEdge : 1;
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return original;
    ctx.drawImage(img, 0, 0, width, height);
    const compressed = canvas.toDataURL("image/webp", PERSISTED_LOGO_QUALITY);
    return compressed.length < original.length ? compressed : original;
  } catch {
    return original;
  }
}
