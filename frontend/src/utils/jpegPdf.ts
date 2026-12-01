import { bytesToBase64 } from './bytesToBase64';

const POINTS_PER_MM = 72 / 25.4;
const REVOKE_DELAY_MS = 40_000;
const encoder = new TextEncoder();

type JpegInfo = { width: number; height: number; components: number };
type Page = { image: number; widthPt: string; heightPt: string };

function readJpegInfo(bytes: Uint8Array): JpegInfo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (bytes[0] === 0xff && bytes[1] === 0xd8 && offset + 9 < bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1];
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      return {
        height: view.getUint16(offset + 5),
        width: view.getUint16(offset + 7),
        components: bytes[offset + 9],
      };
    }
    offset += marker === 0xff ? 1 : 2 + view.getUint16(offset + 2);
  }
  throw new Error('La página PDF no es un JPEG válido.');
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function pdfDate(date: Date): string {
  return `D:${date.toISOString().replace(/\D/g, '').slice(0, 14)}Z`;
}

/** PDF cuyas páginas son una imagen JPEG a página completa; las imágenes repetidas se guardan una vez. */
export class JpegPdf {
  private readonly images: { bytes: Uint8Array<ArrayBuffer>; info: JpegInfo }[] = [];
  private readonly pages: Page[] = [];

  addPage(jpeg: Uint8Array, widthMm: number, heightMm: number): void {
    const info = readJpegInfo(jpeg);
    let image = this.images.findIndex((entry) => sameBytes(entry.bytes, jpeg));
    if (image < 0) image = this.images.push({ bytes: Uint8Array.from(jpeg), info }) - 1;
    this.pages.push({
      image,
      widthPt: (widthMm * POINTS_PER_MM).toFixed(2),
      heightPt: (heightMm * POINTS_PER_MM).toFixed(2),
    });
  }

  toBlob(): Blob {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    const offsets: number[] = [];
    let length = 0;
    const write = (data: string | Uint8Array<ArrayBuffer>) => {
      const bytes = typeof data === 'string' ? Uint8Array.from(encoder.encode(data)) : data;
      parts.push(bytes);
      length += bytes.length;
    };
    const object = (id: number, dictionary: string, stream?: string | Uint8Array<ArrayBuffer>) => {
      offsets[id] = length;
      write(`${id} 0 obj\n${dictionary}\n`);
      if (stream !== undefined) {
        write('stream\n');
        write(stream);
        write('\nendstream\n');
      }
      write('endobj\n');
    };
    const pageId = (index: number) => 4 + index * 2;
    const imageId = (index: number) => 4 + this.pages.length * 2 + index;

    write('%PDF-1.3\n');
    write(Uint8Array.of(0x25, 0xba, 0xdf, 0xac, 0xe0, 0x0a));
    object(1, `<< /Type /Catalog /Pages 2 0 R /OpenAction [${pageId(0)} 0 R /FitH null] /PageLayout /OneColumn >>`);
    object(
      2,
      `<< /Type /Pages /Count ${this.pages.length} /Kids [${this.pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`,
    );
    object(3, `<< /Producer (Antares) /CreationDate (${pdfDate(new Date())}) >>`);
    this.pages.forEach(({ image, widthPt, heightPt }, index) => {
      const content = `q ${widthPt} 0 0 ${heightPt} 0 0 cm /I Do Q`;
      object(
        pageId(index),
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthPt} ${heightPt}] ` +
          `/Resources << /XObject << /I ${imageId(image)} 0 R >> >> /Contents ${pageId(index) + 1} 0 R >>`,
      );
      object(pageId(index) + 1, `<< /Length ${content.length} >>`, content);
    });
    this.images.forEach(({ bytes, info }, index) => {
      object(
        imageId(index),
        `<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} ` +
          `/ColorSpace /${info.components === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 ` +
          `/Filter /DCTDecode /Length ${bytes.length} >>`,
        bytes,
      );
    });

    const xref = length;
    const rows = offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`);
    write(`xref\n0 ${rows.length + 1}\n0000000000 65535 f \n${rows.join('')}`);
    write(`trailer\n<< /Size ${rows.length + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
  }

  async toBase64(): Promise<string> {
    return bytesToBase64(new Uint8Array(await this.toBlob().arrayBuffer()));
  }

  save(filename: string): void {
    const url = URL.createObjectURL(this.toBlob());
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
  }
}
