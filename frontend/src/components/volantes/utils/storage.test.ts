import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BRAND, DEFAULT_FOOTER } from "../constants";
import type { VolantesDraft } from "../types";
import {
  VOLANTES_DRAFT_STORAGE_KEY,
  clearVolantesDraft,
  draftToStored,
  loadVolantesDraft,
  normalizeStoredDraft,
  saveVolantesDraft,
} from "./storage";

const draft: VolantesDraft = {
  records: [
    {
      id: "flyer-1",
      distrito: "ATE",
      fecha: "2026-09-03",
      horaInicio: "08:00",
      horaFin: "16:00",
      reservorio: "R-01",
      sector: "SECTOR 1",
      zonasAfectadas: "Urb. Principal",
      bulletStyle: "disc",
      districtColor: "#1a9fc4",
      titleSize2up: 110,
    },
  ],
  brand: {
    logoIzquierdo: "data:image/png;base64,left",
    logoDerecho: null,
  },
  footer: {
    logoOperativo: "data:image/png;base64,footer",
    servicioAgua: null,
  },
  heading: {
    titulo: "Título guardado",
    subtitulo: "Subtítulo guardado",
  },
  encabezados: {
    limpiezaReservorios: "Limpieza:",
    zonasAfectadas: "Zonas:",
    detalleZonas: "Detalle:",
  },
  layoutMode: "3-up",
  selectedRecordId: "flyer-1",
};

describe("volantes draft storage", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", undefined);
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("round-trips the complete draft when IndexedDB is unavailable", async () => {
    await saveVolantesDraft(draft);

    await expect(loadVolantesDraft()).resolves.toEqual(draft);
  });

  it("stores the schema version and timestamp separately from draft data", () => {
    const stored = draftToStored(draft, 123);

    expect(stored.version).toBe(1);
    expect(stored.updatedAt).toBe(123);
    expect(stored.records).toEqual(draft.records);
  });

  it("clears the saved draft explicitly", async () => {
    await saveVolantesDraft(draft);
    await clearVolantesDraft();

    await expect(loadVolantesDraft()).resolves.toBeNull();
    expect(localStorage.getItem(VOLANTES_DRAFT_STORAGE_KEY)).toBeNull();
  });

  it.each(["{", '{"version":2,"records":[]}', '{"version":1,"records":[{}]}'])("preserves unreadable drafts %s", async (raw) => {
    localStorage.setItem(VOLANTES_DRAFT_STORAGE_KEY, raw);
    await expect(loadVolantesDraft()).rejects.toThrow();
    expect(localStorage.getItem(VOLANTES_DRAFT_STORAGE_KEY)).toBe(raw);
    await clearVolantesDraft();
    await expect(loadVolantesDraft()).resolves.toBeNull();
  });

  it("ignores malformed records while keeping a valid draft", () => {
    const normalized = normalizeStoredDraft({
      version: 1,
      updatedAt: 10,
      records: [draft.records[0], { id: "invalid" }],
      brand: draft.brand,
      footer: draft.footer,
      heading: draft.heading,
      encabezados: draft.encabezados,
      layoutMode: draft.layoutMode,
      selectedRecordId: draft.selectedRecordId,
    });

    expect(normalized?.records).toEqual(draft.records);
  });

  it("replaces stale bundled asset URLs with the current defaults but keeps uploads", () => {
    const normalized = normalizeStoredDraft({
      ...draftToStored(draft, 10),
      brand: {
        logoIzquierdo: "data:image/png;base64,left",
        logoDerecho: "/src/assets/volanteo-assets/logo_sedapal.webp",
      },
      footer: {
        logoOperativo: "./assets/images/logo_acciona-old.webp",
        servicioAgua: null,
      },
    });

    expect(normalized?.brand).toEqual({
      logoIzquierdo: "data:image/png;base64,left",
      logoDerecho: DEFAULT_BRAND.logoDerecho,
    });
    expect(normalized?.footer).toEqual({
      logoOperativo: DEFAULT_FOOTER.logoOperativo,
      servicioAgua: null,
    });
  });
});
