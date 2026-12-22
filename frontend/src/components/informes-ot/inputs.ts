import { systemApi } from '../../api/systemApi';

export type Slot = 'template' | 'cuadro' | 'photos';
const photo = /\.(png|jpe?g)$/i;

async function scan(entry: FileSystemEntry): Promise<File[]> {
  if (entry.isFile)
    return new Promise((resolve, reject) => (entry as FileSystemFileEntry).file((file) => resolve([file]), reject));
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const result: File[] = [];
  for (;;) {
    const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!entries.length) return result;
    for (const child of entries) result.push(...(await scan(child)));
  }
}

export async function inputs(slot: Slot, drop?: DataTransfer) {
  let paths: string[];
  if (drop) {
    const entries = Array.from(drop.items, (item) => item.webkitGetAsEntry());
    const files = entries.some(Boolean)
      ? (await Promise.all(entries.map((e) => (e ? scan(e) : [])))).flat()
      : Array.from(drop.files);
    paths = files.map((f) => window.electronAPI?.getPathForFile(f) || '');
    if (!paths.length || paths.some((p) => !p)) throw new Error('No se pudo leer la selección. Usa el selector.');
  } else {
    paths = (slot === 'photos' ? await systemApi.dialogFolder() : await systemApi.dialogFiles()).paths;
    if (!paths.length) return;
  }
  if (slot !== 'photos') {
    if (paths.length !== 1 || !/\.xlsx$/i.test(paths[0])) throw new Error('Selecciona un solo archivo .xlsx.');
    return { paths, label: paths[0] };
  }
  const files = paths.filter((p) => photo.test(p)).sort();
  if (!files.length) throw new Error('La carpeta no contiene fotos JPG o PNG.');
  const parts = files[0].split(/[\\/]/);
  parts.pop();
  while (parts.length && !files.every((f) => f.startsWith(parts.join('\\') + '\\'))) parts.pop();
  return { paths: files, label: parts.join('\\') || files[0] };
}
