(() => {
  if (window.__openCouponsLoaded) return;
  window.__openCouponsLoaded = true;

  const api = globalThis.browser ?? globalThis.chrome;
  const P = globalThis.OC_PLATFORMS;
  const store = globalThis.OC_DOMAINS.storeKey(location.hostname);
  const RUN_KEY = "__open_coupons_run";
  const MAX_CODES = 60;
  const BATCH = 10, PAUSE_MS = 1500, COOLDOWN_MS = 10 * 60 * 1000, TRIED_MS = 24 * 3600 * 1000;
  const RATE_RX = /too many (\w+ )?(attempts|requests|tries|codes)|rate.?limit(ed| exceeded)|slow down|try(ing)? (this )?again (later|in \d+|in a (few )?(minute|moment|while))|temporarily (blocked|locked)|(maximum|max) (number of )?(attempts|tries)/i;
  const SETTLE_QUIET_MS = 700, SETTLE_MAX_MS = 7000, SETTLE_MIN_MS = 400;
  const CHECKOUT_URL_RX = /cart|checkout|basket|\bbag\b|order|payment|billing|purchase|subscribe|plans?\b|pricing/i;
  const ERROR_RX = /invalid|not valid|isn.t valid|expired|not applicable|doesn.t exist|does not exist|cannot be applied|can.t be applied|not eligible|unable to apply|minimum|not recognized|ungültig|no válido|non valide/i;

  const REMOVE_TEXT_RX = /^\s*(remove( (coupon|code|promo( code)?|discount))?|delete|clear|[×✕✖x])\s*$/i;
  const REMOVE_ATTR_RX = /remove|delete/i;
  const COUPON_CTX_RX = /coupon|promo|voucher|discount code|code applied|applied code/i;
  const CART_ITEM_RX = /\bqty\b|quantity|save for later|wishlist|move to|edit (item|lens)|add to (cart|bag)/i;
  const NOT_CODE = new Set(["APPLY", "APPLIED", "CODE", "CODES", "COUPON", "PROMO", "REMOVE", "DELETE", "CLEAR", "DISCOUNT", "SAVE", "SAVED",
    "SAVINGS", "TOTAL", "ORDER", "OFFER", "HERE", "NONE", "NULL", "BELOW", "ABOVE", "REQUIRED", "INVALID", "AREA", "HTML", "FREE", "SHIPPING", "YOUR", "THIS"]);
  const PAGE_TEXT_RX = /\b(?:[Cc]ode|CODE)\b\s*[:\-–]?\s*["“']?([A-Z][A-Z0-9]{3,19})\b/g;
  const PAGE_DATA_RX = [/(?:promoCode|couponCode|promo_code|coupon_code|discountCode)\\*"\s*:\s*\\*"([A-Z][A-Z0-9]{3,19})\\*"/g,
    /(?:[Pp]romo_?[Cc]ode|[Cc]oupon_?[Cc]ode)[^\n]{0,60}?\bcode\\*"\s*:\s*\\*"([A-Z][A-Z0-9]{3,19})\\*"/g];

  let known = [];
  let storeSel = null;
  let running = false;
  let ui = null;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const send = (msg) => api.runtime.sendMessage(msg).catch(() => null);

  function setValue(input, value) {
    input.focus();
    const proto = Object.getPrototypeOf(input);
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function submit(loc) {
    if (loc.apply && P.visible(loc.apply)) {
      loc.apply.disabled = false;
      loc.apply.click();
      return;
    }
    const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
    loc.input.dispatchEvent(new KeyboardEvent("keydown", opts));
    loc.input.dispatchEvent(new KeyboardEvent("keyup", opts));
    if (loc.input.form && typeof loc.input.form.requestSubmit === "function") loc.input.form.requestSubmit();
  }

  function settle() {
    return new Promise((resolve) => {
      const start = Date.now();
      let last = start;
      const obs = new MutationObserver(() => { last = Date.now(); });
      obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
      const timer = setInterval(() => {
        const now = Date.now();
        if ((now - start >= SETTLE_MIN_MS && now - last >= SETTLE_QUIET_MS) || now - start >= SETTLE_MAX_MS) {
          clearInterval(timer); obs.disconnect(); resolve();
        }
      }, 100);
    });
  }

  function readTotal(loc) {
    const el = (loc.cfg && P.q(loc.cfg.total)) || P.findTotalGeneric();
    return el ? P.parseAmount(el.textContent) : null;
  }

  function signal(loc) {
    const cfg = loc.cfg || {};
    if (cfg.success && P.q(cfg.success)) return "success";
    if (cfg.failure && P.q(cfg.failure)) return "failure";
    let box = loc.input;
    for (let d = 0; d < 3 && box && box.parentElement; d++) box = box.parentElement;
    if (box && ERROR_RX.test(box.innerText || "")) return "failure";
    return null;
  }

  async function locateWithReveal() {
    let loc = P.locate(store, storeSel);
    if (!loc.input && loc.reveal) {
      loc.reveal.click();
      await sleep(600);
      loc = P.locate(store, storeSel);
    }
    return loc.input ? loc : null;
  }

  let refusedRequests = 0;
  try {
    new PerformanceObserver((list) => { refusedRequests += list.getEntries().filter((e) => e.responseStatus === 429).length; })
      .observe({ type: "resource" });
  } catch (_) {  }

  const rateText = () => RATE_RX.test(document.body.innerText || "");
  const stored = async (key) => (await api.storage.local.get([key]))[key];

  async function batchCodes(original, all) {
    const every = [...new Set(known.map((k) => k.c).filter(Boolean))].slice(0, MAX_CODES).filter((c) => c !== original);
    const seen = await stored("tried:" + store);
    let tried = !all && seen && Date.now() - seen.t < TRIED_MS ? seen.codes : [];
    let queue = every.filter((c) => !tried.includes(c));
    if (!queue.length) { tried = []; queue = every; }
    const limit = await stored("limit:" + store);
    const size = Math.min(limit || (all ? MAX_CODES : BATCH), all ? MAX_CODES : BATCH);
    return { queue, tried, size: size + (original ? 1 : 0), original };
  }

  function bound(code, base) {
    const v = known.find((k) => k.c === code)?.v;
    if (!v || base == null) return Infinity;
    return Math.max(v.p ? base * v.p / 100 : 0, v.a || 0);
  }
  const savedSoFar = (run) => {
    const best = pickBest(run);
    return best && best.total != null && run.base != null ? run.base - best.total : 0;
  };
  const beaten = (run, code) => !run.all && savedSoFar(run) > 0 && bound(code, run.base) <= savedSoFar(run) + 0.005;

  function nextCode(run) {
    if (run.original && !run.results.length) return run.original;
    if (run.results.length >= run.size) return null;
    while (run.queue.length) {
      const code = run.queue.shift();
      if (!beaten(run, code)) return code;
      run.skipped.push(code);
    }
    return null;
  }

  function findApplied(last) {
    const codes = [last, ...known.map((k) => k.c)].filter(Boolean);
    for (const el of document.querySelectorAll("button, a, [role='button'], input[type='button']")) {
      if (!P.visible(el)) continue;
      const text = (el.textContent || el.value || "").trim();
      const attrs = [el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("data-testid"), el.id, el.getAttribute("class")]
        .filter(Boolean).join(" ");
      if (!REMOVE_TEXT_RX.test(text) && !REMOVE_ATTR_RX.test(attrs)) continue;
      let box = el;
      for (let d = 0; d < 4 && box && box !== document.body; d++, box = box.parentElement) {
        const around = box.innerText || "";
        if (around.length > 250 || CART_ITEM_RX.test(around) || box.querySelector("select, input[type='number']")) break;
        const ctx = COUPON_CTX_RX.test(`${around} ${attrs}`);
        const hit = codes.find((c) => new RegExp(`(^|[^A-Za-z0-9])${c.replace(/[^A-Za-z0-9]/g, "\\$&")}($|[^A-Za-z0-9])`, "i").test(around));
        if (hit && (hit === last || ctx)) return { btn: el, code: hit };
        if (ctx) {
          const token = (around.match(/\b[A-Z0-9]{4,20}\b/g) || []).find((t) => /[A-Z]/.test(t) && !NOT_CODE.has(t));
          if (token) return { btn: el, code: token };
          if (/applied/i.test(around)) return { btn: el, code: null };
        }
      }
    }
    return null;
  }

  async function removeApplied(last) {
    const loc = P.locate(store, storeSel);
    const btn = (loc.cfg && P.q(loc.cfg.remove)) || findApplied(last)?.btn;
    if (btn) { btn.click(); await settle(); }
  }

  async function tryCode(code, previous) {
    await removeApplied(previous);
    let loc = await locateWithReveal();
    if (!loc) return { code, total: null, signal: "no-field" };
    setValue(loc.input, code);
    submit(loc);
    await settle();
    loc = (await locateWithReveal()) || loc;
    return { code, total: readTotal(loc), signal: signal(loc) };
  }

  function saveRun(run) { sessionStorage.setItem(RUN_KEY, JSON.stringify(run)); }
  function loadRun() {
    try {
      const run = JSON.parse(sessionStorage.getItem(RUN_KEY) || "null");
      return run && Date.now() - run.updated < 120000 ? run : null;
    } catch (_) { return null; }
  }

  function pickBest(run) {
    let best = null;
    for (const r of run.results) {
      if (r.signal === "no-field") continue;
      const lowered = r.total != null && run.base != null && r.total < run.base - 0.004;
      if (!lowered && r.signal !== "success") continue;
      if (!best || (r.total ?? Infinity) < (best.total ?? Infinity)) best = r;
    }
    return best;
  }

  async function runTrials(run) {
    running = true;
    showProgress(run);
    for (let code; !run.stopped && (code = nextCode(run));) {
      run.updated = Date.now(); run.pending = code; saveRun(run);
      const refused = refusedRequests;
      const res = await tryCode(code, run.results.at(-1)?.code);
      run.pending = null;
      if ((!run.rateSeen && rateText()) || refusedRequests > refused) { run.limited = true; break; }
      run.results.push(res); run.updated = Date.now(); saveRun(run);
      showProgress(run);
      await sleep(PAUSE_MS);
    }
    const tested = run.results.map((r) => r.code);
    await api.storage.local.set({ ["tried:" + store]: { t: Date.now(), codes: [...new Set([...(run.tried || []), ...tested])] } });
    if (run.limited) {
      await api.storage.local.set({ ["limit:" + store]: Math.max(3, tested.length - 2), ["block:" + store]: Date.now() });
      sessionStorage.removeItem(RUN_KEY);
      running = false;
      showLimited(run, pickBest(run));
      return;
    }
    const best = pickBest(run);
    if (best) {
      run.finalizing = best.code; run.updated = Date.now(); saveRun(run);
      const res = await tryCode(best.code, run.results.at(-1)?.code);
      if (res.total != null) best.total = res.total;
    } else if (run.original) {
      await tryCode(run.original, run.results.at(-1)?.code);
    } else {
      await removeApplied(run.results.at(-1)?.code);
      const loc = await locateWithReveal();
      if (loc) setValue(loc.input, "");
    }
    sessionStorage.removeItem(RUN_KEY);
    running = false;
    showDone(run, best);
  }

  async function startRun(force, all) {
    const blocked = await stored("block:" + store);
    if (!force && blocked && Date.now() - blocked < COOLDOWN_MS) {
      const mins = Math.ceil((COOLDOWN_MS - (Date.now() - blocked)) / 60000);
      render(`<div class="t">This store limited code attempts</div><div>Waiting about ${mins} more minutes is safest.</div>`,
        [["Close", close, true], ["Try anyway", () => startRun(true, all)]], "message");
      return;
    }
    const applied = findApplied(null);
    if (applied && !applied.code && !force) {
      render(`<div class="t">A coupon is already applied</div><div>Its code could not be read, so it cannot be put back afterwards. Note it first if you want to keep it.</div>`,
        [["Remove it and try codes", () => startRun(true, all), true], ["Cancel", close]], "message");
      return;
    }
    if (applied) { applied.btn.click(); await settle(); }
    const loc = await locateWithReveal();
    if (!loc) { showMessage("No coupon field found on this page. Open the cart or checkout page and try again."); return; }
    const original = applied?.code || null;
    const batch = await batchCodes(original, all);
    const run = { store, ...batch, all: !!all, skipped: [], rateSeen: rateText(), results: [], base: readTotal(loc),
      started: Date.now(), updated: Date.now(), pending: null, stopped: false };
    await runTrials(run);
  }

  async function resumeRun(run) {
    if (run.finalizing) {
      const best = pickBest(run) || { code: run.finalizing, total: null };
      const loc = await locateWithReveal();
      const now = loc ? readTotal(loc) : null;
      if (now != null) best.total = now;
      sessionStorage.removeItem(RUN_KEY);
      showDone(run, best);
      return;
    }
    if (run.pending) {
      const loc = await locateWithReveal();
      run.results.push({ code: run.pending, total: loc ? readTotal(loc) : null, signal: loc ? signal(loc) : null });
      run.pending = null;
    }
    await runTrials(run);
  }

  function watchManualEntry() {
    let armed = null;
    const arm = () => {
      if (running) return;
      const loc = P.locate(store, storeSel);
      if (!loc.input || !loc.input.value.trim()) return;
      armed = { code: loc.input.value.trim(), base: readTotal(loc) };
      settle().then(() => checkManual(armed));
    };
    document.addEventListener("click", (e) => {
      const loc = P.locate(store, storeSel);
      if (loc.input && loc.apply && (e.target === loc.apply || loc.apply.contains(e.target))) arm();
    }, true);
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const loc = P.locate(store, storeSel);
      if (loc.input && e.target === loc.input) arm();
    }, true);
  }

  async function checkManual(armed) {
    if (!armed || running) return;
    const code = armed.code;
    if (known.some((k) => k.c.toUpperCase() === code.toUpperCase())) return;
    const loc = P.locate(store, storeSel);
    const total = readTotal(loc), sig = loc.input ? signal(loc) : findApplied(code) ? "success" : null;
    const worked = sig === "success" || (sig !== "failure" && total != null && armed.base != null && total < armed.base - 0.004);
    if (!worked) return;
    const prefs = (await send({ action: "prefs" })) || {};
    if (prefs.shareAsk === false) return;
    showSharePrompt(code);
  }

  function panel() {
    if (ui) return ui;
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>
      .box{font:14px/1.4 system-ui,sans-serif;background:#fff;color:#1a1a1a;border:1px solid #c8c8c8;border-radius:8px;
        box-shadow:0 4px 16px rgba(0,0,0,.18);padding:12px 14px;max-width:320px}
      .t{font-weight:600;margin-bottom:6px}.row{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}
      button{font:inherit;border-radius:6px;border:1px solid #888;background:#f4f4f4;padding:4px 10px;cursor:pointer}
      button.p{background:#1f6f43;border-color:#1f6f43;color:#fff}.m{color:#555;font-size:12px}code{font-weight:600}
      @media (prefers-color-scheme: dark){.box{background:#1f1f1f;color:#eee;border-color:#444}button{background:#333;color:#eee}.m{color:#aaa}}
    </style><div class="box"></div>`;
    document.documentElement.appendChild(host);
    ui = { host, box: root.querySelector(".box") };
    return ui;
  }
  function close() { if (ui) { ui.host.remove(); ui = null; } }
  function render(html, buttons = [], state = "") {
    const { box, host } = panel();
    host.dataset.ocState = state;
    box.innerHTML = html + (buttons.length ? `<div class="row"></div>` : "");
    const row = box.querySelector(".row");
    for (const [label, fn, primary] of buttons) {
      const b = document.createElement("button");
      b.textContent = label; if (primary) b.className = "p";
      b.addEventListener("click", fn);
      row.appendChild(b);
    }
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const money = (v) => (v == null ? "unknown" : v.toFixed(2));

  function showOffer() {
    const n = Math.min(known.length, MAX_CODES), first = Math.min(n, BATCH);
    render(`<div class="t">Open Coupons</div><div>${n} known code${n === 1 ? "" : "s"} for ${esc(store)}. Try the top ${first} and keep the one giving the lowest total?</div>`,
      [["Try codes", () => startRun(), true], ["Not now", () => { sessionStorage.setItem("__open_coupons_dismissed", "1"); close(); }]], "offer");
  }
  function showProgress(run) {
    const left = run.queue.filter((c) => !beaten(run, c)).length + (run.pending ? 1 : 0);
    const total = Math.max(run.results.length, Math.min(run.size, run.results.length + left));
    render(`<div class="t">Trying codes: ${run.results.length} of ${total}</div>
      <div class="m">Total before codes: ${money(run.base)}. Lowest so far: ${money(pickBest(run)?.total ?? null)}.</div>`,
      [["Stop", () => { run.stopped = true; saveRun(run); }]], "progress");
  }
  function showLimited(run, best) {
    render(`<div class="t">The store is limiting code attempts</div><div>Stopped after ${run.results.length} codes.${best ? ` Best so far: <code>${esc(best.code)}</code>. If it is not applied, enter it after a few minutes.` : ""}</div>
      <div class="m">Next time fewer codes are tried here, starting with untried ones.</div>`, [["Close", close, true]], "limited:" + (best?.code || "none"));
  }
  function showDone(run, best) {
    const rest = run.queue.filter((c) => !beaten(run, c)).length;
    const skipped = run.skipped.length + run.queue.length - rest;
    const more = rest ? [[`Try ${Math.min(rest, BATCH)} more`, () => startRun()]] : [];
    if (skipped) more.push(["Try all anyway", () => startRun(false, true)]);
    const note = skipped ? ` Skipped ${skipped} listed to save no more.` : "";
    if (best) {
      const saved = run.base != null && best.total != null ? ` Total ${money(run.base)} to ${money(best.total)}.` : "";
      render(`<div class="t">Applied <code>${esc(best.code)}</code></div><div>${saved} Tried ${run.results.length} codes.${note}</div>`, [["Close", close, true], ...more], "done:" + best.code);
    } else {
      render(`<div class="t">No code lowered the total</div><div class="m">Tried ${run.results.length} codes on ${esc(store)}.</div>`, [["Close", close, true], ...more], "done:none");
    }
  }
  function showMessage(text) { render(`<div>${esc(text)}</div>`, [["Close", close]], "message"); }
  function showSharePrompt(code) {
    render(`<div class="t">The code <code>${esc(code)}</code> worked</div>
      <div>Share it with the open code database? It sends the site (${esc(store)}) and the code, and nothing else.</div>`,
      [["Share", async () => {
        const r = await send({ action: "share", store, code });
        if (r && r.url) window.open(r.url, "_blank", "noopener");
        showMessage(r && r.sent ? "Shared. Thank you." : r && r.url ? "Press Submit on the GitHub page to finish." : "The code could not be shared.");
      }, true],
       ["No", close], ["Never ask", async () => { await send({ action: "setPrefs", prefs: { shareAsk: false } }); close(); }]], "share:" + code);
  }

  function pageCodes() {
    const found = new Set();
    const take = (rx, text) => { for (const m of text.matchAll(rx)) if (!NOT_CODE.has(m[1])) found.add(m[1]); };
    take(PAGE_TEXT_RX, (document.body.innerText || "").slice(0, 200000));
    for (const s of document.scripts) {
      const t = s.textContent || "";
      if (t.length < 4000000 && /promo|coupon|discountCode/i.test(t)) for (const rx of PAGE_DATA_RX) take(rx, t);
    }
    return [...found].slice(0, 20);
  }

  async function collectPageCodes() {
    const codes = pageCodes();
    if (!codes.length) return;
    await send({ action: "seen", store, codes });
    const have = new Set(known.map((k) => k.c.toUpperCase()));
    known = [...codes.filter((c) => !have.has(c)).map((c) => ({ c, d: "Seen on this site" })), ...known];
  }

  async function init() {
    const res = await send({ action: "codes", store });
    known = (res && res.codes) || [];
    storeSel = (res && res.selectors) || null;
    watchManualEntry();
    await collectPageCodes();
    setTimeout(() => { if (!running) collectPageCodes(); }, 4000);
    const run = loadRun();
    if (run && run.store === store) { resumeRun(run); return; }
    if (!known.length) await sleep(4500);
    if (!known.length || sessionStorage.getItem("__open_coupons_dismissed")) return;
    const prefs = (await send({ action: "prefs" })) || {};
    if (prefs.autoOffer === false) return;
    const autorun = /\.test$/.test(location.hostname) && location.hash === "#oc-autorun";
    const offerIfReady = () => {
      if (running || ui) return !!ui;
      const loc = P.locate(store, storeSel);
      const checkout = CHECKOUT_URL_RX.test(location.pathname);
      if (!(loc.input || findApplied(null) || (loc.reveal && (checkout || P.findTotalGeneric())))) return false;
      if (autorun) { history.replaceState(null, "", location.pathname + location.search); startRun(); } else showOffer();
      return true;
    };
    if (offerIfReady()) return;
    let timer = null;
    const watcher = new MutationObserver(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (sessionStorage.getItem("__open_coupons_dismissed") || offerIfReady()) watcher.disconnect();
      }, 1000);
    });
    watcher.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open"] });
  }

  api.runtime.onMessage.addListener((msg) => {
    if (msg && msg.action === "tryNow") { startRun(false, msg.all); }
  });

  init();
})();
