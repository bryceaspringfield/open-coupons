const api = globalThis.browser ?? globalThis.chrome;

const DB_URL = "https://bryceaspringfield.github.io/open-coupons/data/";
const SHARE_ENDPOINT = "";
const REFRESH_MS = 24 * 3600 * 1000;
const DEFAULT_PREFS = { autoOffer: true, shareAsk: true };

let meta = null;
let refreshing = false;
const bundled = (name) => fetch(api.runtime.getURL("data/" + name)).then((r) => r.json());

function shardOf(domain, n) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(domain)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h % n;
}

async function loadMeta() {
  if (!meta) {
    const got = await api.storage.local.get(["meta"]);
    meta = got.meta || { ...(await bundled("index.json")), fetched: 0 };
    api.storage.local.remove("db");
  }
  if (DB_URL && !refreshing && Date.now() - (meta.fetched || 0) > REFRESH_MS) refreshDb();
  return meta;
}

async function lookup(store) {
  const m = await loadMeta();
  const key = "shard" + shardOf(store, m.shards);
  const got = m.fetched ? await api.storage.local.get([key]) : {};
  const part = got[key] || await bundled(`shards/${shardOf(store, m.shards)}.json`);
  return { codes: part.domains[store] || [], selectors: (part.selectors || {})[store] || null, generated: m.generated };
}

async function refreshDb() {
  refreshing = true;
  try {
    const get = async (name) => { const r = await fetch(DB_URL + name, { credentials: "omit", cache: "no-cache" }); if (!r.ok) throw new Error(name); return r.json(); };
    const fresh = await get("index.json");
    if (!fresh.shards) return;
    if (fresh.generated !== meta.generated || !meta.fetched) {
      const todo = [...Array(fresh.shards).keys()];
      await Promise.all([0, 1, 2, 3].map(async () => {
        for (let i = todo.pop(); i !== undefined; i = todo.pop()) {
          const part = await get(`shards/${i}.json`);
          if (!part.domains) throw new Error("shard " + i);
          await api.storage.local.set({ ["shard" + i]: part });
        }
      }));
    }
    meta = { ...fresh, fetched: Date.now() };
    await api.storage.local.set({ meta });
  } catch (_) {  }
  finally { refreshing = false; }
}

async function prefs() {
  const got = await api.storage.local.get(["prefs"]);
  return { ...DEFAULT_PREFS, ...(got.prefs || {}) };
}

async function share(store, code) {
  const got = await api.storage.local.get(["shareQueue"]);
  const queue = got.shareQueue || [];
  if (!queue.some((x) => x.store === store && x.code === code)) queue.push({ store, code });
  let sent = false;
  if (SHARE_ENDPOINT) {
    const keep = [];
    for (const item of queue) {
      try {
        const r = await fetch(SHARE_ENDPOINT, { method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ store: item.store, code: item.code }) });
        if (r.ok) { if (item.store === store && item.code === code) sent = true; } else keep.push(item);
      } catch (_) { keep.push(item); }
    }
    queue.length = 0; queue.push(...keep);
  }
  await api.storage.local.set({ shareQueue: queue });
  return { sent, queued: queue.length };
}

api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg && msg.action) {
      case "codes": return lookup(String(msg.store));
      case "prefs": return prefs();
      case "setPrefs": { const p = { ...(await prefs()), ...msg.prefs }; await api.storage.local.set({ prefs: p }); return p; }
      case "share": return share(String(msg.store).slice(0, 253), String(msg.code).slice(0, 64));
      case "status": {
        const d = await loadMeta();
        const q = (await api.storage.local.get(["shareQueue"])).shareQueue || [];
        return { generated: d.generated, stores: d.stores, queued: q.length };
      }
      default: return null;
    }
  })().then(sendResponse);
  return true;
});
