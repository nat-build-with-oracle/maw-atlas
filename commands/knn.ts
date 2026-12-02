/**
 * maw atlas knn --lance=DIR [--port=8091] — meaning search over an `embed --lance=DIR` table.
 *
 * A loopback-only HTTP server (scripts/atlas-lance.py knn): POST /knn {q, k, guild_ids?, channel_ids?,
 * author_ids?, since?, until?} → {model, dim, took_ms, hits: [{message_id, guild_id, channel_id, thread_id, ts, score}]},
 * GET /stats → rows per guild. Exact cosine search, no ANN index. It has NO auth, so it refuses any
 * non-loopback --host: put it behind something that has auth (discord-pb's PocketBase routes do).
 * It refuses to start when the table was embedded with another model than --model: query vectors
 * and table vectors must come from the same model. Query text is never logged.
 */
import { atlasLanceArgv } from "../lib/lance-uv";
import type { CommandMeta, Log } from "../lib/command-types";

export const meta: CommandMeta = {
  name: "knn",
  help: "knn --lance=DIR [--port=8091] [--url=URL --model=M]   loopback meaning-search server over an embed --lance table (POST /knn, GET /stats)",
  treeLines: [
    "knn --lance=DIR      serve meaning search over that table on 127.0.0.1 (no auth: loopback only)",
    "--port=N             default 8091",
    "--url=URL --model=M  query embedder; must be the model the table was embedded with",
  ],
  tokenRequirement: "none",
};

const PASS = ["--lance=", "--port=", "--host=", "--model=", "--url="];

export async function run(log: Log, _token: string, args: string[]) {
  const rest = args.slice(1);
  const bad = rest.filter(a => !PASS.some(p => a.startsWith(p)));
  if (bad.length || !rest.some(a => a.startsWith("--lance="))) {
    log("usage: maw atlas knn --lance=DIR [--port=8091] [--url=URL --model=M]");
    if (bad.length) throw new Error(`unknown argument ${bad.join(" ")} — flags take =, e.g. --port=8091`);
    return;
  }
  const uv = Bun.which("uv");
  if (!uv) throw new Error("knn needs uv to run its LanceDB reader — brew install uv (https://docs.astral.sh/uv/)");
  const proc = Bun.spawn(atlasLanceArgv(uv, "knn", rest), {
    stdout: "inherit", stderr: "inherit", stdin: "ignore", env: { ...process.env, PYTHONUNBUFFERED: "1" },
  });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`atlas-lance.py knn exited ${code}`);
}
