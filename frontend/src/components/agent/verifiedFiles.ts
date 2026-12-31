import { createContext, useContext, useEffect, useState } from 'react';
import { agentApi, type AgentFileInfo } from '../../api/agentApi';
import { FileSessionContext, localPreviewResource } from './filePreviewContext';

const DELIVERABLE = /\.(pdf|xlsx|xlsm|xls|csv|tsv|docx|zip|md|txt)$/i;
const MAX_FILES = 20;

const REFERENCE = /\]\((<[^>\n]+>|(?:attachment|adj|sandbox):[^)\n]+|[^)\s]+)\)|`([^`\n]+)`/gi;

export function fileReferences(text: string, all = false): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(REFERENCE)) {
    const resource = localPreviewResource(match[1] ?? match[2]);
    if (resource && (all || DELIVERABLE.test(resource))) found.add(resource);
    if (found.size === MAX_FILES) break;
  }
  const plain = text.replace(REFERENCE, ' ').replace(/https?:\/\/\S+/gi, ' ');
  for (const [name] of plain.matchAll(
    /(?<![\p{L}\p{N}_./\\-])[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.[a-z0-9]{2,5}(?![\p{L}\p{N}_])/giu,
  )) {
    if (found.size >= MAX_FILES) break;
    if (localPreviewResource(name) && (all || DELIVERABLE.test(name))) found.add(name);
  }
  return [...found];
}

const infoCache = new Map<string, Promise<AgentFileInfo[]>>();

export function loadInfo(sessionId: string, resources: string[]) {
  const key = `${sessionId}\n${resources.join('\n')}`;
  let hit = infoCache.get(key);
  if (!hit) {
    hit = agentApi.agentFileInfo(sessionId, resources).then((result) => result.files);
    const release = () => {
      if (infoCache.get(key) === hit) infoCache.delete(key);
    };
    void hit.then(release, release);
    infoCache.set(key, hit);
    if (infoCache.size > 200) infoCache.delete(infoCache.keys().next().value!);
  }
  return hit;
}

export function _resetFileInfoCache() {
  infoCache.clear();
}

export const VerifiedFiles = createContext<Set<string> | null>(null);

export function useVerifiedFiles(text: string, streaming: boolean) {
  const session = useContext(FileSessionContext);
  const key = streaming ? '' : session && fileReferences(text, true).join('\n');
  const [verified, setVerified] = useState<{ session: string; key: string; names: Set<string> }>();
  useEffect(() => {
    if (!session || !key) return;
    let active = true;
    void loadInfo(session, key.split('\n')).then(
      (items) => {
        if (active) setVerified({ session, key, names: new Set(items.filter((i) => i.exists).map((i) => i.resource)) });
      },
      () => {
        if (active) setVerified(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [session, key]);
  if (!session) return null;
  return verified?.session === session && verified.key === key ? verified.names : new Set<string>();
}
