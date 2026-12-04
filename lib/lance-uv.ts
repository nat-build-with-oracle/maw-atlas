/**
 * lance-uv — how every command runs scripts/atlas-lance.py: through uv, with lancedb PINNED.
 * One pin for the writer (embed) and the reader (knn), so a table is never written by one lancedb
 * and read by another; bump it here only, then re-run `atlas-lance.py self-test`.
 */
import { join } from "path";

export const LANCEDB = "lancedb==0.42.1";
export const ATLAS_LANCE = join(import.meta.dir, "..", "scripts", "atlas-lance.py");

/** argv for `uv run … python -I atlas-lance.py <sub> ...rest` */
export function atlasLanceArgv(uv: string, sub: string, rest: string[]): string[] {
  return [uv, "run", "--quiet", "--with", LANCEDB, "--with", "pyarrow", "python", "-I", ATLAS_LANCE, sub, ...rest];
}
