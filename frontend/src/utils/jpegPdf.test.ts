import { describe, expect, it, vi } from 'vitest';
import { JpegPdf } from './jpegPdf';

function jpeg(width: number, height: number, components = 3, seed = 0): Uint8Array {
  const high = (n: number) => n >> 8;
  const low = (n: number) => n & 0xff;
  return Uint8Array.of(
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x04,
    seed,
    0x00,
    0xff,
    0xc4,
    0x00,
    0x03,
    0x00,
    0xff,
    0xc0,
    0x00,
    0x08,
    0x08,
    high(height),
    low(height),
    high(width),
    low(width),
    components,
    0xff,
    0xd9,
  );
}

async function pdfText(pdf: JpegPdf): Promise<string> {
  const bytes = new Uint8Array(await pdf.toBlob().arrayBuffer());
  return Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
}

describe('JpegPdf', () => {
  it('escribe una página por imagen con el tamaño en puntos y las dimensiones del JPEG', async () => {
    const pdf = new JpegPdf();
    pdf.addPage(jpeg(1600, 1131), 297, 210);
    pdf.addPage(jpeg(794, 1123, 1), 210, 297);
    const text = await pdfText(pdf);
    expect(text.startsWith('%PDF-1.3\n')).toBe(true);
    expect(text).toContain('/Type /Pages /Count 2');
    expect(text).toContain('/MediaBox [0 0 841.89 595.28]');
    expect(text).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(text).toContain('/Width 1600 /Height 1131 /ColorSpace /DeviceRGB');
    expect(text).toContain('/Width 794 /Height 1123 /ColorSpace /DeviceGray');
  });

  it('cada entrada de la tabla xref apunta a su objeto', async () => {
    const pdf = new JpegPdf();
    pdf.addPage(jpeg(10, 20), 210, 297);
    pdf.addPage(jpeg(30, 40), 210, 297);
    const text = await pdfText(pdf);
    const xref = Number(/startxref\n(\d+)/.exec(text)?.[1]);
    expect(text.slice(xref, xref + 5)).toBe('xref\n');
    const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]));
    expect(offsets).toHaveLength(9);
    offsets.forEach((offset, index) => expect(text.slice(offset)).toMatch(new RegExp(`^${index + 1} 0 obj\\n`)));
  });

  it('guarda una sola vez las imágenes repetidas', async () => {
    const pdf = new JpegPdf();
    pdf.addPage(jpeg(10, 20), 210, 297);
    pdf.addPage(jpeg(10, 20, 3, 1), 210, 297);
    pdf.addPage(jpeg(10, 20), 210, 297);
    const text = await pdfText(pdf);
    expect(text).toContain('/Count 3');
    expect(text.match(/\/Subtype \/Image/g)).toHaveLength(2);
  });

  it('rechaza bytes que no son JPEG', () => {
    expect(() => new JpegPdf().addPage(new Uint8Array(16), 210, 297)).toThrow('JPEG válido');
    expect(() => new JpegPdf().addPage(new Uint8Array(), 210, 297)).toThrow('JPEG válido');
  });

  it('descarga con el nombre indicado y exporta base64', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pdf');
    const clicked: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
    vi.useFakeTimers();
    try {
      const pdf = new JpegPdf();
      pdf.addPage(jpeg(10, 20), 210, 297);
      pdf.save('padron.pdf');
      expect(clicked).toEqual(['padron.pdf']);
      vi.useRealTimers();
      expect(atob(await pdf.toBase64()).startsWith('%PDF-1.3')).toBe(true);
    } finally {
      vi.useRealTimers();
      click.mockRestore();
      createObjectURL.mockRestore();
    }
  });
});
