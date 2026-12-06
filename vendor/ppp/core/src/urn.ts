export interface PppUrn {
  peerId: string;
  itemId: string;
  episodeId?: string;
}

const SCHEME = 'ppp://';

export function buildUrn(peerId: string, itemId: string, episodeId?: string): string {
  const base = `${SCHEME}${encodeURIComponent(peerId)}/${encodeURIComponent(itemId)}`;
  return episodeId ? `${base}#${encodeURIComponent(episodeId)}` : base;
}

export function parseUrn(input: string): PppUrn | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed.toLowerCase().startsWith(SCHEME)) return null;
  const rest = trimmed.slice(SCHEME.length);
  const hashAt = rest.indexOf('#');
  const episodeRaw = hashAt >= 0 ? rest.slice(hashAt + 1) : '';
  const path = hashAt >= 0 ? rest.slice(0, hashAt) : rest;
  const slashAt = path.indexOf('/');
  if (slashAt <= 0) return null;
  const peerRaw = path.slice(0, slashAt);
  const itemRaw = path.slice(slashAt + 1);
  if (!peerRaw || !itemRaw) return null;
  try {
    const urn: PppUrn = {
      peerId: decodeURIComponent(peerRaw),
      itemId: decodeURIComponent(itemRaw),
    };
    if (episodeRaw) urn.episodeId = decodeURIComponent(episodeRaw);
    return urn;
  } catch {
    return null;
  }
}

export function isPppUrn(input: string): boolean {
  return parseUrn(input) !== null;
}
