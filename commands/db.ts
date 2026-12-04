/**
 * maw atlas db — query a discord-pb server (PocketBase holding the backed-up guilds) from the CLI.
 *
 *   maw atlas db setup --endpoint=https://host:8443 --email=cli@… --pass=<pass entry>
 *   maw atlas db search <words…> [--meaning] [--guild=<id|name>] [--channel=<id>] [--author=<id>]
 *                      [--since=YYYY-MM-DD] [--until=…] [--limit=N] [--full] [--json]
 *   maw atlas db context <messageId> [--before=N] [--after=N] [--json]
 *   maw atlas db status [--json]
 *
 * Search modes are the server's: exact words (FTS5 trigram, substring, Thai works; a word under 3
 * characters falls back to LIKE) or --meaning (vectors from `maw atlas knn`). They are never fused.
 *
 * Config: ~/.maw/atlas-db.json holds the endpoint, the account email, its auth collection and the NAME
 * of the `pass` entry with its password, never the password. The token is cached in
 * ~/.maw/atlas-db-token.json (mode 0600) until it expires; a 401 signs in again once.
 * Env: ATLAS_DB_URL overrides the endpoint, ATLAS_DB_TOKEN skips sign-in.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import type { CommandMeta, Log } from "../lib/command-types";

export const meta: CommandMeta = {
  name: "db",
  help: "db setup|search|context|status   query a discord-pb server: exact words or --meaning, guild/channel/author/date filters, context around a hit",
  treeLines: [
    "db setup --endpoint=URL --email=E --pass=ENTRY   save where and how to sign in (password stays in pass)",
    "db search <words…> [--meaning] [--guild=id|name] [--channel=id] [--author=id] [--since=D] [--until=D] [--limit=N] [--full] [--json]",
    "db context <messageId> [--before=N] [--after=N] [--json]   the conversation around one message",
    "db status [--json]   messages, text and vectors per guild",
  ],
  tokenRequirement: "none",
};

const DIR = join(homedir(), ".maw");
const CONF = join(DIR, "atlas-db.json");
const TOKF = join(DIR, "atlas-db-token.json");

interface Conf { endpoint: string; email: string; pass: string; collection: string }

// ── tiny terminal styling (off when not a TTY or NO_COLOR) ──────────────────
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = c("2"), bold = c("1"), blue = c("38;5;75"), yellow = c("38;5;222"), green = c("38;5;114"), red = c("38;5;203");

function flag(args: string[], name: string): string | undefined {
  const a = args.find(x => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : undefined;
}
const has = (args: string[], name: string) => args.includes(`--${name}`);

function loadConf(): Conf | null {
  if (!existsSync(CONF)) return null;
  const conf = JSON.parse(readFileSync(CONF, "utf8")) as Conf;
  if (process.env.ATLAS_DB_URL) conf.endpoint = process.env.ATLAS_DB_URL;
  return conf;
}

function need(): Conf {
  const conf = loadConf();
  if (!conf) {
    throw new Error("no discord-pb endpoint set up yet — run:\n" +
      "  maw atlas db setup --endpoint=https://<host>:8443 --email=<reader email> --pass=<pass entry>");
  }
  return conf;
}

function passShow(entry: string): string {
  const p = Bun.spawnSync(["pass", "show", entry], { stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) {
    throw new Error(`pass show ${entry} failed: ${p.stderr.toString().trim()}\n  pass ls | rg discord-pb`);
  }
  return p.stdout.toString().split("\n")[0];
}

function jwtExp(token: string): number {
  try { return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).exp || 0; } catch { return 0; }
}

async function signIn(conf: Conf): Promise<string> {
  const r = await fetch(`${conf.endpoint}/api/collections/${conf.collection}/auth-with-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: conf.email, password: passShow(conf.pass) }),
  }).catch((e) => { throw new Error(`cannot reach ${conf.endpoint} (${e.message})\n  curl -sI ${conf.endpoint}/api/health`); });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) {
    throw new Error(`sign-in as ${conf.email} (${conf.collection}) failed: HTTP ${r.status} ${j.message || ""}\n` +
      `  check the account on the server: just reader email=${conf.email} entry=${conf.pass}`);
  }
  mkdirSync(DIR, { recursive: true });
  writeFileSync(TOKF, JSON.stringify({ endpoint: conf.endpoint, email: conf.email, token: j.token }), { mode: 0o600 });
  chmodSync(TOKF, 0o600);
  return j.token;
}

async function token(conf: Conf, fresh = false): Promise<string> {
  if (process.env.ATLAS_DB_TOKEN) return process.env.ATLAS_DB_TOKEN;
  if (!fresh && existsSync(TOKF)) {
    const t = JSON.parse(readFileSync(TOKF, "utf8"));
    if (t.endpoint === conf.endpoint && t.email === conf.email && jwtExp(t.token) > Date.now() / 1000 + 60) return t.token;
  }
  return signIn(conf);
}

async function api(conf: Conf, path: string): Promise<any> {
  for (const fresh of [false, true]) {
    const r = await fetch(conf.endpoint + path, { headers: { Authorization: await token(conf, fresh) } })
      .catch((e) => { throw new Error(`cannot reach ${conf.endpoint} (${e.message})\n  curl -sI ${conf.endpoint}/api/health`); });
    if (r.status === 401 && !fresh && !process.env.ATLAS_DB_TOKEN) continue;
    const j: any = await r.json().catch(() => ({}));
    if (r.status === 503) throw new Error(`${j.message || "vector search is down"}\n  just knn    # in discord-pb's lab dir`);
    if (!r.ok) throw new Error(`${path.split("?")[0]}: HTTP ${r.status} ${j.message || ""}`);
    return j;
  }
}

const when = (s: string) => (s || "").replace("T", " ").slice(0, 16);
const oneLine = (s: string) => (s || "").replace(/\s+/g, " ").trim();

// ── subcommands ─────────────────────────────────────────────────────────────

async function setup(log: Log, args: string[]) {
  const old = loadConf();
  const conf: Conf = {
    endpoint: (flag(args, "endpoint") || old?.endpoint || "").replace(/\/+$/, ""),
    email: flag(args, "email") || old?.email || "",
    pass: flag(args, "pass") || old?.pass || "",
    collection: flag(args, "collection") || old?.collection || "readers",
  };
  if (!conf.endpoint || !conf.email || !conf.pass) {
    log("usage: maw atlas db setup --endpoint=https://<host>:8443 --email=<reader email> --pass=<pass entry> [--collection=readers]");
    log("  on the discord-pb server, `just reader` creates the account and prints this line filled in");
    return;
  }
  mkdirSync(DIR, { recursive: true });
  writeFileSync(CONF, JSON.stringify(conf, null, 2) + "\n");
  await signIn(conf);
  const s = await api(conf, "/api/dpb/status");
  const n = s.guilds.reduce((a: number, g: any) => a + g.messages, 0);
  log(`${green("✓")} ${conf.endpoint} as ${conf.email} — ${s.guilds.length} guilds, ${n.toLocaleString()} messages, ` +
    `vectors ${s.knn.up ? s.knn.rows.toLocaleString() : red("down")}`);
  log(dim(`  saved ${CONF} (no password in it); try: maw atlas db search <words>`));
}

async function guildIds(conf: Conf, want: string): Promise<string> {
  if (/^\d+(,\d+)*$/.test(want)) return want;
  const s = await api(conf, "/api/dpb/status");
  const hits = s.guilds.filter((g: any) => g.name.toLowerCase().includes(want.toLowerCase()));
  if (!hits.length) {
    throw new Error(`no guild named like "${want}" — known: ${s.guilds.map((g: any) => g.name).join(", ")}`);
  }
  return hits.map((g: any) => g.guild).join(",");
}

async function search(log: Log, args: string[]) {
  const words = args.filter(a => !a.startsWith("--"));
  if (!words.length) {
    log("usage: maw atlas db search <words…> [--meaning] [--guild=id|name] [--channel=id] [--author=id] [--since=D] [--until=D] [--limit=N] [--full] [--json]");
    return;
  }
  const conf = need();
  const p = new URLSearchParams({ q: words.join(" "), mode: has(args, "meaning") || has(args, "vector") ? "vector" : "fts" });
  p.set("limit", flag(args, "limit") || "20");
  const g = flag(args, "guild");
  if (g) p.set("guild", await guildIds(conf, g));
  for (const k of ["channel", "author", "since", "until"]) { const v = flag(args, k); if (v) p.set(k, v); }
  if (has(args, "full")) p.set("full", "1");
  const r = await api(conf, "/api/dpb/search?" + p);
  if (has(args, "json")) return log(JSON.stringify(r, null, 2));
  for (const it of r.items) {
    const where = it.parent_name ? `${it.parent_name}›${it.channel_name}` : it.channel_name;
    const score = r.mode === "vector" ? yellow(it.score.toFixed(3)) + " " : "";
    log(`${score}${dim(when(it.sent))} ${blue("#" + where)} ${dim(it.guild_name)} ${bold(it.author_name)}${it.bot ? dim(" bot") : ""}`);
    log(`  ${has(args, "full") ? it.text : oneLine(it.snippet)}`);
    log(dim(`  ↳ maw atlas db context ${it.did}`));
  }
  log(dim(`${r.count} results · ${r.how} · ${r.took_ms} ms`));
}

async function context(log: Log, args: string[]) {
  const did = args.find(a => /^\d{5,25}$/.test(a));
  if (!did) return log("usage: maw atlas db context <messageId> [--before=N] [--after=N] [--json]");
  const conf = need();
  const p = new URLSearchParams({ before: flag(args, "before") || "10", after: flag(args, "after") || "10" });
  const r = await api(conf, `/api/dpb/messages/${did}/context?${p}`);
  if (has(args, "json")) return log(JSON.stringify(r, null, 2));
  const where = r.parent_name ? `${r.parent_name}›${r.channel_name}` : r.channel_name;
  log(`${blue("#" + where)} ${dim(r.guild_name)}`);
  for (const l of r.lines) {
    const head = `${dim(when(l.sent))} ${bold(l.author)}${l.bot ? dim(" bot") : ""}`;
    const text = (l.text || dim("(no text)")).split("\n").map((s: string) => "  " + s).join("\n");
    log(l.match ? `${yellow("▶")} ${head}\n${yellow(text)}` : `  ${head}\n${text}`);
  }
}

async function status(log: Log, args: string[]) {
  const conf = need();
  const s = await api(conf, "/api/dpb/status");
  if (has(args, "json")) return log(JSON.stringify(s, null, 2));
  log(`${conf.endpoint} · vectors ${s.knn.up ? `${s.knn.model} ${s.knn.dim}-d` : red("down")}`);
  const w = Math.max(...s.guilds.map((g: any) => g.name.length), 5);
  log(dim(`${"guild".padEnd(w)}  ${"messages".padStart(9)}  ${"text".padStart(9)}  ${"vectors".padStart(9)}  run`));
  for (const g of s.guilds) {
    const v = g.vectors == null ? "-" : g.vectors.toLocaleString();
    const mark = g.messages !== g.manifest_messages ? red(" ≠ manifest") : (g.vectors != null && g.vectors < g.with_text ? yellow(" embedding…") : "");
    log(`${g.name.padEnd(w)}  ${g.messages.toLocaleString().padStart(9)}  ${g.with_text.toLocaleString().padStart(9)}  ${v.padStart(9)}  ${dim(g.run_stamp)}${mark}`);
  }
}

export async function run(log: Log, _token: string, args: string[]) {
  const [sub, ...rest] = args.slice(1);
  switch (sub) {
    case "setup": return setup(log, rest);
    case "search": case "s": return search(log, rest);
    case "context": case "ctx": return context(log, rest);
    case "status": return status(log, rest);
    default:
      for (const l of meta.treeLines!) log("maw atlas " + l);
  }
}
