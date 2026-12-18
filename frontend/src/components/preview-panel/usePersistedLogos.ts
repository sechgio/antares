import { useEffect, useRef, useState } from "react";
import {
  compressLogoForStorage,
  loadPersistedLogo,
  savePersistedLogo,
} from "./utils/persistedLogo";

const LOGO_LEFT_KEY = "antares_preview_logo_left";
const LOGO_RIGHT_KEY = "antares_preview_logo_right";

export function usePersistedLogos(onError: (message: string) => void) {
  const [logoLeft, setLogoLeft] = useState<string | null>(null);
  const [logoRight, setLogoRight] = useState<string | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    for (const [key, setLogo] of [[LOGO_LEFT_KEY, setLogoLeft], [LOGO_RIGHT_KEY, setLogoRight]] as const) {
      try {
        const logo = loadPersistedLogo(key);
        if (logo) setLogo(logo.dataUrl);
      } catch {
        onErrorRef.current("No se pudo leer el logo guardado. Se conserva el original.");
      }
    }
  }, []);

  const handleLogoUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    side: "left" | "right",
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const result = await compressLogoForStorage(file);
      const { key, setLogo } = {
        left: { key: LOGO_LEFT_KEY, setLogo: setLogoLeft },
        right: { key: LOGO_RIGHT_KEY, setLogo: setLogoRight },
      }[side];
      if (!savePersistedLogo(key, result, `logo-${side}`)) {
        onError("No se pudo guardar el logo seleccionado.");
        return;
      }
      setLogo(result);
    } catch {
      onError("No se pudo cargar el logo seleccionado");
    }
  };

  return { logoLeft, logoRight, handleLogoUpload };
}
