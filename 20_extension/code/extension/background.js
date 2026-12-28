const api = globalThis.browser ?? globalThis.chrome;

const DB_URL = "https://bryceaspringfield.github.io/open-coupons/data/";
const SHARE_ENDPOINT = "";
const SUBMIT_URL = "https://github.com/bryceaspringfield/open-coupons/issues/new";
const SEEN_MS = 60 * 24 * 3600 * 1000;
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
  const listed = part.domains[store] || [];
  const seen = ((await api.storage.local.get(["seen:" + store]))["seen:" + store] || []).filter((x) => Date.now() - x.t < SEEN_MS);
  const top = new Set(seen.map((x) => x.c));
  const codes = [...seen.map((x) => ({ c: x.c, d: "Seen on this site" })), ...listed.filter((k) => !top.has(k.c.toUpperCase()))];
  return { codes, selectors: (part.selectors || {})[store] || null, generated: m.generated };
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

async function remember(store, codes) {
  const key = "seen:" + store;
  const old = (await api.storage.local.get([key]))[key] || [];
  const fresh = codes.map((c) => ({ c, t: Date.now() }));
  await api.storage.local.set({ [key]: [...fresh, ...old.filter((x) => !codes.includes(x.c))].slice(0, 20) });
}

async function share(store, code) {
  store = store.trim().toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, "").replace(/\/.*$/, "");
  code = code.trim().toUpperCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(store) || !/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(code)) return { sent: false, invalid: true };
  await remember(store, [code]);
  if (SHARE_ENDPOINT) {
    try {
      const r = await fetch(SHARE_ENDPOINT, { method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ store, code }) });
      if (r.ok) return { sent: true };
    } catch (_) {  }
  }
  return { sent: false, url: `${SUBMIT_URL}?title=${encodeURIComponent(`code: ${store} ${code}`)}&body=${encodeURIComponent("Submitted from the Open Coupons extension.")}` };
}

api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg && msg.action) {
      case "codes": return lookup(String(msg.store));
      case "prefs": return prefs();
      case "setPrefs": { const p = { ...(await prefs()), ...msg.prefs }; await api.storage.local.set({ prefs: p }); return p; }
      case "seen": return remember(String(msg.store).slice(0, 253), (msg.codes || []).map((c) => String(c).slice(0, 32)).slice(0, 20));
      case "share": return share(String(msg.store).slice(0, 253), String(msg.code).slice(0, 64));
      case "status": {
        const d = await loadMeta();
        return { generated: d.generated, stores: d.stores };
      }
      default: return null;
    }
  })().then(sendResponse);
  return true;
});
