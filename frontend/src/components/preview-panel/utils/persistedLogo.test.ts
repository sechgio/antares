import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePersistedLogos } from "../usePersistedLogos";
import {
  clearPersistedLogo,
  compressLogoForStorage,
  loadPersistedLogo,
  savePersistedLogo,
} from "./persistedLogo";

describe("persistedLogo storage", () => {
  beforeEach(() => localStorage.clear());

  it("round-trip guarda y carga dataUrl + fileName", () => {
    savePersistedLogo("k", "data:image/png;base64,x", "logo.png");
    expect(loadPersistedLogo("k")).toEqual({
      dataUrl: "data:image/png;base64,x",
      fileName: "logo.png",
    });
  });

  it("distingue la ausencia de JSON dañado y conserva el original", () => {
    expect(loadPersistedLogo("missing")).toBeNull();
    localStorage.setItem("bad", "{no-json");
    expect(() => loadPersistedLogo("bad")).toThrow();
    expect(localStorage.getItem("bad")).toBe("{no-json");
    localStorage.setItem("bad", "{}");
    expect(() => loadPersistedLogo("bad")).toThrow(/formato/);
  });

  it("abrir y volver a abrir conserva ambos originales si uno está corrupto", () => {
    const report = vi.fn();
    localStorage.setItem("antares_preview_logo_left", "{");
    savePersistedLogo("antares_preview_logo_right", "data:right", "right.png");
    for (let i = 0; i < 2; i++) {
      const hook = renderHook(() => usePersistedLogos(report));
      expect(hook.result.current.logoRight).toBe("data:right");
      hook.unmount();
      expect(localStorage.getItem("antares_preview_logo_left")).toBe("{");
    }
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("clear elimina la clave", () => {
    savePersistedLogo("k", "d", "f");
    clearPersistedLogo("k");
    expect(loadPersistedLogo("k")).toBeNull();
  });
});

describe("compressLogoForStorage", () => {
  it("pasa sin comprimir archivos no-imagen", async () => {
    const file = new File(["hola"], "doc.txt", { type: "text/plain" });
    const result = await compressLogoForStorage(file);
    expect(result).toMatch(/^data:/);
  });

  it("pasa sin comprimir SVG", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
    const file = new File([svg], "logo.svg", { type: "image/svg+xml" });
    const result = await compressLogoForStorage(file);
    expect(result).toContain("data:");
  });
});
