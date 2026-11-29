import { md5 } from '@/utils/md5';
import type { RemoteBookConfig } from './wire';

/**
 * Fork: paired copies.
 *
 * Two files can hold the same book with identical chapter files but different
 * bytes elsewhere. Example: a Storyteller ReadAloud EPUB3 and the same file
 * with its audio deleted. Their `book_hash` differs, so file sync would keep
 * their progress apart, yet a position in one points to the same spot in the
 * other. Pairing lets them share progress and notes exactly.
 *
 * Two copies pair when both hold:
 *   - the same `metaHash` (title, authors, identifier), and
 *   - the same content fingerprint (chapter files in reading order, each with
 *     its uncompressed size).
 *
 * Discovery: each device writes a small pointer file per book,
 *   <rootPath>/Readest/pairs/<metaHash>/<bookHash>.json
 * so a reader lists one directory to find its copies. The per-book
 * `config.json` layout is unchanged; official clients never read `pairs/`.
 */

/** A spine section as the document loader exposes it. */
export interface FingerprintSection {
  id: string;
  size: number;
}

/**
 * Hash of the reading-order chapter list and each chapter's uncompressed size.
 * Undefined when the book has no sections or a size is unknown, so a book we
 * can't fingerprint never pairs. KOReader can compute the same value from the
 * OPF spine and the zip index.
 */
export const computeContentFingerprint = (
  sections: readonly FingerprintSection[] | undefined | null,
): string | undefined => {
  if (!sections || sections.length === 0) return undefined;
  if (sections.some((s) => !s.id || !(s.size > 0))) return undefined;
  return md5(sections.map((s) => `${s.id}\t${s.size}`).join('\n'));
};

/** The pointer file at `pairs/<metaHash>/<bookHash>.json`. */
export interface PairEntry {
  schemaVersion: 1;
  bookHash: string;
  metaHash: string;
  contentFingerprint: string;
  updatedAt: number;
}

export const buildPairEntry = (
  bookHash: string,
  metaHash: string,
  contentFingerprint: string,
): PairEntry => ({
  schemaVersion: 1,
  bookHash,
  metaHash,
  contentFingerprint,
  updatedAt: Date.now(),
});

export const parsePairEntry = (raw: string | null): PairEntry | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PairEntry;
    if (
      !parsed ||
      parsed.schemaVersion !== 1 ||
      typeof parsed.bookHash !== 'string' ||
      typeof parsed.metaHash !== 'string' ||
      typeof parsed.contentFingerprint !== 'string'
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

/** The book hash a pointer file name (`<bookHash>.json`) stands for. */
export const bookHashFromPairEntryName = (name: string): string | null =>
  /^[0-9a-f]{32}\.json$/.test(name) ? name.slice(0, -'.json'.length) : null;

/**
 * A paired copy's config, made safe to merge into this book. Read-aloud packs
 * live in the other copy's own folder, so they stay out.
 */
export const toPairedPayload = (remote: RemoteBookConfig): RemoteBookConfig => {
  const copy = { ...remote };
  delete copy.ttsPacks;
  return copy;
};
