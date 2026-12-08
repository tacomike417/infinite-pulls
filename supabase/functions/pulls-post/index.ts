// PULLS-POST, ON THE SERVER (7 Dec 2026).
//
// This used to be a program on Mike's computer (~/.local/bin/pulls-post). It
// stopped on Dec 2 because it only ran when his computer was on and set up just
// right. Mike, 7 Dec 2026: "why does it run from my computer? That's not cool."
// So the same job lives here now and a Supabase timer wakes it.
//
// WHAT IT DOES, twice a day (12 PM and 7 PM New York time):
//   takes the oldest shop video (a Loop from @InfinitePullsTCG) that has not been
//   sent out yet, writes a short caption, and has Buffer post it as:
//     Instagram Reel (in ~6 min), Facebook (in ~36 min), Instagram Story (in ~66 min).
//   Then it ticks the Share Desk so that video never goes out again.
//   One video per run, so the same one can never go twice in a day.
//
// SAFE TO CALL ANY TIME. The timer calls it every hour; it only posts in the
// 12 PM and 7 PM hours, and only once per hour. ?check=1 posts nothing and just
// says what it sees.
//
// Secrets: BUFFER_API_KEY, OPENAI_API_KEY (the same ones the computer used).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const ACCOUNT = "InfinitePullsTCG";
const CDN = "https://vz-bf34e88b-2d7.b-cdn.net";
const BUFFER = "https://api.buffer.com";
const BUCKET = "outbox";
const SLOTS = [12, 19]; // New York hours
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

const RULES =
  "You write Instagram captions for Infinite Pulls, a free social app for Pokemon card collectors. " +
  "The brand line: An entire social app for your Pokemon obsession. We should probably have adult supervision. " +
  "Voice: a funny collector friend who is a little unhinged about cardboard. Playful, warm, never mean, no gatekeeping. " +
  "Never give price, value or investment talk. Never promise anything. No brand names except Pokemon. " +
  "Plain words. American spelling. No hashtags. One emoji at most. " +
  "One or two short sentences, under 180 characters. Do not mention a website or a link. " +
  "You are given the caption the video already has in the app. Keep its show name if it has one. " +
  "Answer with the caption only.";

function tail(svc: string) {
  return svc === "facebook"
    ? "Show off your pulls free: https://infinitepulls.com"
    : "Show off your pulls free. Link in bio: infinitepulls.com\n#pokemon #pokemontcg #pokemoncards";
}

function nyHour(d = new Date()) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(d));
}

async function gql(key: string, query: string, variables: Record<string, unknown> = {}) {
  const r = await fetch(BUFFER, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({ query, variables }),
  });
  if (r.status === 401 || r.status === 403) throw new Error("Buffer did not accept the key.");
  const j = await r.json().catch(() => null);
  if (!j) throw new Error("Buffer answered " + r.status);
  if (j.errors?.length) throw new Error("Buffer: " + j.errors.map((e: { message?: string }) => e.message).join("; "));
  return j.data;
}

type Ch = { id: string; name: string; service: string };
async function channels(key: string) {
  const found: Record<string, Ch> = {};
  const d = await gql(key, "query { account { organizations { id name } } }");
  for (const org of d.account.organizations) {
    const c = await gql(key, `query { channels(input:{organizationId:"${org.id}"}){ id name service } }`);
    for (const ch of c.channels as Ch[]) {
      const name = (ch.name || "").toLowerCase().replace(/ /g, "");
      const svc = (ch.service || "").toLowerCase();
      if (name.includes("infinitepull") && (svc === "instagram" || svc === "facebook")) found[svc] = ch;
    }
  }
  return found;
}

const CREATE = `mutation($input: CreatePostInput!){ createPost(input:$input){
  ... on PostActionSuccess { post { id dueAt } }
  ... on MutationError { message } } }`;

async function bufferPost(key: string, ch: Ch, text: string, url: string, when: Date, metas: (Record<string, unknown> | null)[]) {
  const base: Record<string, unknown> = {
    text, channelId: ch.id, schedulingType: "automatic", mode: "customScheduled",
    dueAt: when.toISOString().replace(/\.\d{3}Z$/, ".000Z"), assets: [{ video: { url } }],
  };
  let last = "?";
  for (const m of metas) {
    const input = m ? { ...base, metadata: m } : base;
    try {
      const d = await gql(key, CREATE, { input });
      if (d.createPost?.post) return { ok: true, info: d.createPost.post.id };
      last = d.createPost?.message || "?";
    } catch (e) {
      last = String((e as Error).message);
    }
  }
  return { ok: false, info: last };
}

async function aiCaption(okey: string, hint: string) {
  if (!okey) return "";
  try {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + okey },
      body: JSON.stringify({
        model: "gpt-4o-mini", temperature: 1.0,
        messages: [
          { role: "system", content: RULES },
          { role: "user", content: hint ? "The video's caption in the app: " + hint : "The video has no caption. Write a general fun line about showing off pulls." },
        ],
      }),
    });
    const j = await r.json();
    return String(j.choices?.[0]?.message?.content || "").trim().replace(/^"|"$/g, "");
  } catch {
    return "";
  }
}

function loopUrls(l: { video_guid: string; resolutions?: string | null }) {
  const have = (String(l.resolutions || "").match(/\d+/g) || []).map(Number).filter((n) => n <= 720).sort((a, b) => b - a);
  const first = have[0] || 480;
  return [first, 720, 480, 360].map((r) => `${CDN}/${l.video_guid}/play_${r}p.mp4`);
}

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const check = u.searchParams.has("check");
  const say = (body: Record<string, unknown>, status = 200) => {
    console.log(JSON.stringify(body));
    return Response.json(body, { status });
  };
  try {
    const bkey = Deno.env.get("BUFFER_API_KEY") || "";
    const okey = Deno.env.get("OPENAI_API_KEY") || "";
    if (!bkey) return say({ ok: false, error: "BUFFER_API_KEY is not set" }, 500);
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

    // What is waiting: the shop's Loops not yet shared to Instagram (or skipped), oldest first.
    const { data: who } = await sb.from("profiles").select("id").ilike("username", ACCOUNT).limit(1);
    if (!who?.length) return say({ ok: false, error: "Could not find @" + ACCOUNT }, 500);
    const { data: loops, error: le } = await sb.from("user_loops")
      .select("id, video_guid, caption, resolutions, created_at")
      .eq("user_id", who[0].id).eq("status", "ready").order("created_at", { ascending: true }).limit(1000);
    if (le) throw le;
    const { data: marks, error: me } = await sb.from("share_desk").select("item, place, done_at").limit(20000);
    if (me) throw me;
    const by: Record<string, Set<string>> = {};
    for (const m of marks || []) (by[m.item] ??= new Set()).add(m.place);
    const waiting = (loops || []).filter((l) => {
      const m = by["loop:" + l.id] || new Set();
      return !m.has("skip") && !m.has("instagram");
    });

    const ch = await channels(bkey);
    if (check) {
      return say({
        ok: true, mode: "check", buffer: "works",
        instagram: ch.instagram?.name || "NOT FOUND", facebook: ch.facebook?.name || "NOT FOUND",
        caption_writer: okey ? "key set" : "no key (uses the app's caption)",
        waiting: waiting.length, next: waiting[0]?.caption || null,
      });
    }

    // Only in the 12 PM and 7 PM hours, and only once in that hour.
    const hour = nyHour();
    if (!SLOTS.includes(hour)) return say({ ok: true, skipped: "not a posting hour (" + hour + ")" });
    const hourAgo = Date.now() - 90 * 60 * 1000;
    if ((marks || []).some((m) => m.place === "instagram" && new Date(m.done_at).getTime() > hourAgo)) {
      return say({ ok: true, skipped: "already posted this slot" });
    }
    if (!ch.instagram && !ch.facebook) return say({ ok: false, error: "Buffer has no Infinite Pulls channel connected." }, 500);
    if (!waiting.length) return say({ ok: true, skipped: "nothing waiting" });

    const l = waiting[0];
    const have = by["loop:" + l.id] || new Set();
    const hint = String(l.caption || "").trim();

    // The video host only hands files to the site itself, so fetch it like the site does
    // and park a copy where Buffer can reach it.
    let raw: Uint8Array | null = null, lastCode = 0;
    for (const url of loopUrls(l)) {
      const r = await fetch(url, { headers: { Referer: "https://infinitepulls.com/", Origin: "https://infinitepulls.com", "User-Agent": UA } });
      lastCode = r.status;
      if (r.ok) {
        const b = new Uint8Array(await r.arrayBuffer());
        if (b.length > 20000) { raw = b; break; }
      }
    }
    if (!raw) return say({ ok: false, error: "The video file would not open (" + lastCode + "). Nothing was posted." }, 502);
    if (raw.length > 50e6) return say({ ok: false, error: "Video over 50 MB. Nothing was posted." }, 502);

    await sb.storage.createBucket(BUCKET, { public: true }).catch(() => {});
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    const name = `${stamp}-${l.id.slice(0, 8)}.mp4`;
    const up = await sb.storage.from(BUCKET).upload(name, raw, { contentType: "video/mp4", upsert: true });
    if (up.error) return say({ ok: false, error: "The video would not upload: " + up.error.message }, 502);
    const fileUrl = sb.storage.from(BUCKET).getPublicUrl(name).data.publicUrl;

    const cap = (await aiCaption(okey, hint)) || hint || "Big pull energy.";
    const now = Date.now();
    const plan: [string, string, string, number, (Record<string, unknown> | null)[]][] = [
      ["instagram", "instagram", "Instagram Reel", 6, [{ instagram: { type: "reel", shouldShareToFeed: true } }]],
      ["facebook", "facebook", "Facebook", 36, [{ facebook: { type: "reel" } }, { facebook: { type: "post" } }, null]],
      ["instagram", "story", "Instagram Story", 66, [{ instagram: { type: "story", shouldShareToFeed: false } }]],
    ];
    const done: string[] = [], bad: string[] = [];
    for (const [svc, place, label, mins, metas] of plan) {
      if (!ch[svc] || have.has(place)) continue;
      const r = await bufferPost(bkey, ch[svc], cap + "\n\n" + tail(svc), fileUrl, new Date(now + mins * 60000), metas);
      if (r.ok) done.push(place); else bad.push(label + ": " + r.info);
    }
    if (done.length) {
      const { error: te } = await sb.from("share_desk").upsert(done.map((p) => ({ item: "loop:" + l.id, place: p })), { onConflict: "item,place" });
      if (te) bad.push("Share Desk tick failed: " + te.message);
    }

    // Take week-old copies back out so the parking spot never fills up.
    const { data: files } = await sb.storage.from(BUCKET).list("", { limit: 500 });
    const cut = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10).replace(/-/g, "");
    const old = (files || []).map((f) => f.name).filter((n) => /^\d{8}-/.test(n) && n.slice(0, 8) < cut);
    if (old.length) await sb.storage.from(BUCKET).remove(old);

    return say({ ok: done.length > 0, posted: hint || l.id, caption: cap, done, refused: bad, still_waiting: waiting.length - 1 }, done.length ? 200 : 502);
  } catch (e) {
    return say({ ok: false, error: String((e as Error).message || e) }, 500);
  }
});
