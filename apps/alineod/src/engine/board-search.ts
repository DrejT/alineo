/**
 * Ranked search over a run's board (plans/30-12-2026/swarm-collaboration.md, phase 2).
 *
 * A read must stay bounded at any group size: a search returns at most `BOARD_SEARCH_MAX` posts,
 * however many the run has. The rank follows ScaleMAS (arXiv 2610.16120): a post's score is its
 * citation weight plus its relevance to the query, normalised to the best match. The weight can
 * reorder relevant posts but cannot surface an unrelated one, because only posts that match the
 * query are scored at all.
 *
 * Citation weight: each later post that cites a post moves its weight a fraction `ALPHA` toward 1,
 * and the weight decays by `GAMMA` for every post written in the run since the last citation, so
 * a post nobody has built on for a long time sinks. ALPHA and GAMMA are the paper's values as a
 * summary reported them; they are not tuned for alineo.
 */
import { db, HAS_POST_FTS } from "../state/db";
import { COLUMNS, toPost, type PostRow } from "./board";
import type { BoardPost } from "../schema";
import type { PostKind } from "@alineo-labs/schema/alineod";

const ALPHA = 0.3;
const GAMMA = 0.98;
/** How many matches are scored before the best are kept. */
const CANDIDATES = 64;

interface Candidate extends PostRow {
  relevance: number;
}

const qCitations = db.query<{ n: number; last: number | null }, [number]>(
  "SELECT COUNT(*) AS n, MAX(seq) AS last FROM post_refs WHERE ref = ?",
);
const qPostsSince = db.query<{ n: number }, [string, number]>(
  "SELECT COUNT(*) AS n FROM posts WHERE run_id = ? AND seq > ?",
);

/** Words of the query as an FTS5 OR query. Quoted, so no word is read as FTS syntax. */
function ftsQuery(q: string): string | null {
  const words = q
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((w) => w.length > 1)
    .slice(0, 16);
  return words.length > 0 ? words.map((w) => `"${w}"`).join(" OR ") : null;
}

function ftsCandidates(runId: string, q: string, kind?: PostKind): Candidate[] {
  const match = ftsQuery(q);
  if (match === null) return [];
  // bm25() is lower for a better match, so its negation is the relevance.
  return db
    .query<Candidate, Array<string | number>>(
      `SELECT ${COLUMNS}, -bm25(posts_fts) AS relevance
       FROM posts_fts JOIN posts p ON p.seq = posts_fts.rowid
       WHERE posts_fts MATCH ? AND p.run_id = ? ${kind ? "AND p.kind = ?" : ""}
       ORDER BY relevance DESC LIMIT ?`,
    )
    .all(match, runId, ...(kind ? [kind] : []), CANDIDATES);
}

/** Without FTS5: posts that contain any word of the query, scored by how many words they hold. */
function substringCandidates(runId: string, q: string, kind?: PostKind): Candidate[] {
  const words = q
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1)
    .slice(0, 16);
  if (words.length === 0) return [];
  const like = words.map(() => "LOWER(p.text) LIKE ?").join(" OR ");
  const rows = db
    .query<PostRow, Array<string | number>>(
      `SELECT ${COLUMNS} FROM posts p
       WHERE p.run_id = ? AND (${like}) ${kind ? "AND p.kind = ?" : ""}
       ORDER BY p.seq DESC LIMIT ?`,
    )
    .all(runId, ...words.map((w) => `%${w}%`), ...(kind ? [kind] : []), CANDIDATES);
  return rows.map((row) => {
    const text = row.text.toLowerCase();
    return { ...row, relevance: words.filter((w) => text.includes(w)).length };
  });
}

/** The citation weight of a post, in [0, 1). */
export function citationWeight(runId: string, seq: number): number {
  const { n, last } = qCitations.get(seq) ?? { n: 0, last: null };
  if (n === 0 || last === null) return 0;
  const weight = 1 - (1 - ALPHA) ** n;
  const since = qPostsSince.get(runId, last)?.n ?? 0;
  return weight * GAMMA ** since;
}

export function searchPosts(
  runId: string,
  q: string,
  opts: { kind?: PostKind; limit: number },
): BoardPost[] {
  const candidates = HAS_POST_FTS
    ? ftsCandidates(runId, q, opts.kind)
    : substringCandidates(runId, q, opts.kind);
  if (candidates.length === 0) return [];
  const best = Math.max(...candidates.map((c) => c.relevance));
  return candidates
    .map((c) => ({
      row: c,
      score: citationWeight(runId, c.seq) + (best > 0 ? c.relevance / best : 0),
    }))
    .sort((a, b) => b.score - a.score || a.row.seq - b.row.seq)
    .slice(0, opts.limit)
    .map(({ row, score }) => ({ ...toPost(row, true), score: Number(score.toFixed(4)) }));
}
