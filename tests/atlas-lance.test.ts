import { expect, test } from "bun:test";
import { atlasLanceArgv } from "../lib/lance-uv";

// The LanceDB writer is python (uv); its self-test builds fake guild folders, uses fake vectors and
// checks every path: rooms, cross-server table, incremental, edits, --full --room, model change,
// --no-guild-tables and knn search. Same pinned lancedb as embed/knn use.
const uv = Bun.which("uv");
test.skipIf(!uv)("scripts/atlas-lance.py self-test", () => {
  const p = Bun.spawnSync(atlasLanceArgv(uv!, "self-test", []));
  const out = p.stdout.toString() + p.stderr.toString();
  expect(out).toMatch(/self-test ok \(\d+ checks\)/);
  expect(p.exitCode).toBe(0);
}, 180_000);
