#!/usr/bin/env python3
import argparse
import os
import gzip
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser

sys.path.insert(0, __import__("os").path.dirname(__file__))
import extract  # noqa: E402

UA = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"
SOURCES = {
    "honey": ("https://www.joinhoney.com", ["/sitemap.xml"], r"^https://www\.joinhoney\.com/shop/[^/?#]+/?$", None),
    "simplycodes": ("https://simplycodes.com", ["/sitemap/index.xml"], r"^https://simplycodes\.com/store/([^/?#]+\.[a-z.]+)/?$", 1),
    "capital_one_shopping": ("https://capitaloneshopping.com", ["/sitemap.xml"], r"^https://capitaloneshopping\.com/s/([^/?#]+\.[a-z.]+)/coupon/?$", 1),
    "couponfollow": ("https://couponfollow.com", ["/sitemap/index.xml"], r"^https://couponfollow\.com/site/([^/?#]+\.[a-z.]+)/?$", 1),
    "coupons_com": ("https://www.coupons.com", ["/sitemap.xml"], r"^https://www\.coupons\.com/coupon-codes/[^/?#]+/?$", None),
    "retailmenot": ("https://www.retailmenot.com", ["/sitemap.xml"], r"^https://www\.retailmenot\.com/view/([^/?#]+\.[a-z.]+)/?$", 1),
    "groupon": ("https://www.groupon.com", ["/sitemap.xml"], r"^https://www\.groupon\.com/coupons/[a-z0-9-]+/?$", None),
    "promocodes_com": ("https://www.promocodes.com", ["/sitemap-stores.xml"], r"^https://www\.promocodes\.com/[^/?#]+-coupons/?$", None),
}


SEEDS = {"honey": ["nike", "target", "amazon", "walmart", "bestbuy", "macys", "sephora", "ulta", "kohls", "wayfair", "adidas",
                   "lowes", "homedepot", "etsy", "chewy", "gap", "oldnavy", "nordstrom", "expedia", "hotels-com"]}
LINK_RX = re.compile(r'(?:https://www\.joinhoney\.com)?/shop/([a-z0-9][a-z0-9-]*)(?=["/?\\])')
NOT_STORE_SLUGS = {"share", "p"}
GAP_BY_SOURCE = {"promocodes_com": 0.1, "retailmenot": 0.1, "honey": 1.0, "capital_one_shopping": 1.0, "simplycodes": 2.0,
                 "couponfollow": 6.0, "groupon": 3.0}
MAX_REFUSALS = 10


IMPERSONATE = {"simplycodes": "safari", "groupon": "safari", "retailmenot": "safari", "couponcabin": "safari"}
BROWSER = {"groupon"}
FIREFOX, PAGE = None, None
CLIENT = None
PROXY = None


def egress_proxy(name):
    import glob, os
    for f in glob.glob(os.path.expanduser("~/.cache/wb_broker/egresses.d/*")):
        for line in open(f):
            p = line.rstrip("\n").split("\t")
            if p and p[0] == name:
                return p[1], p[2] if len(p) > 2 and p[2] else name
    raise SystemExit(f"egress {name} not listed")


sys.path.insert(0, os.path.expanduser("~/.claude/skills/efficiency"))
import wb_gate  # noqa: E402  the broker paces each site and egress pair (/quality, 2026-11-09)
import backoff  # noqa: E402
EGRESS, GAP, BROWSING = None, None, False


def get(url, timeout=45):
    with wb_gate.gate(url, egress=EGRESS, max_age=0, gap=GAP, inflight=1) as g:
        st, data = fetch(url, timeout, g.proxy or PROXY)
        g.done(str(st) if st > 0 else "error")
        return st, data


def browse(url, timeout, proxy):
    global FIREFOX, PAGE
    try:
        if FIREFOX is None:
            from playwright.sync_api import sync_playwright
            FIREFOX = sync_playwright().start().firefox.launch()
        if "/api/redemption/" in url:
            st, text = PAGE.evaluate("async u => { const r = await fetch(u); return [r.status, await r.text()]; }", url)
            return st, text.encode()
        if PAGE:
            PAGE.context.close()
        PAGE = FIREFOX.new_context(proxy={"server": proxy} if proxy else None).new_page()
        r = PAGE.goto(url, timeout=timeout * 1000, wait_until="domcontentloaded")
        body = r.body()[:12_000_000]
        PAGE.wait_for_timeout(4000)
        return r.status, body
    except Exception as e:
        return -1, str(e).encode()[:300]


def fetch(url, timeout, proxy):
    if BROWSING and ("/coupons/" in url or "/api/redemption/" in url):
        return browse(url, timeout, proxy)
    if CLIENT:
        from curl_cffi import requests as creq
        try:
            r = creq.get(url, impersonate=CLIENT, timeout=timeout, proxies={"http": proxy, "https": proxy} if proxy else None)
            data = r.content[:12_000_000]
            if data[:2] == b"\x1f\x8b":
                data = gzip.decompress(data)
            return r.status_code, data
        except Exception as e:
            return -1, str(e).encode()[:300]
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/xml;q=0.9,*/*;q=0.8",
                                               "Accept-Language": "en-US,en;q=0.8"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": proxy, "https": proxy} if proxy else {}))
    try:
        with opener.open(req, timeout=timeout) as r:
            data = r.read(12_000_000)
            if url.endswith(".gz") or data[:2] == b"\x1f\x8b":
                data = gzip.decompress(data)
            return r.status, data
    except urllib.error.HTTPError as e:
        return e.code, b""
    except Exception as e:
        return -1, str(e).encode()[:300]


def sitemap_pages(base, roots, pattern, rp):
    rx = re.compile(pattern)
    queue, seen, pages = [base + r for r in roots], set(), []
    while queue:
        sm = queue.pop(0)
        if sm in seen:
            continue
        seen.add(sm)
        st, body = get(sm)
        if st != 200:
            print(f"sitemap {sm} status {st}", flush=True)
            continue
        xml = body.decode("utf-8", "replace")
        locs = re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", xml)
        if "<sitemapindex" in xml:
            queue.extend(urllib.parse.unquote(l) if "%" not in l else l for l in locs)
        else:
            pages.extend(l for l in locs if rx.match(l))
    return sorted(set(pages))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source", choices=sorted(SOURCES))
    ap.add_argument("--gap", type=float, default=None, help="seconds between requests (default: GAP_BY_SOURCE, else 3)")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--list-only", action="store_true")
    ap.add_argument("--probe", action="store_true", help="exit 0 if one store page answers 200 through this egress")
    ap.add_argument("--egress", default=None)
    ap.add_argument("--shard", default="0/1")
    ap.add_argument("--set", default="", help="a new shard set (r21), when the shard count changes: files seed_<source>_<set>_s<I>")
    ap.add_argument("--max-minutes", type=float, default=0, help="stop cleanly after this many minutes")
    ap.add_argument("--max-age-days", type=float, default=6, help="refetch pages read longer ago than this")
    a = ap.parse_args()
    base, roots, pattern, key_group = SOURCES[a.source]
    global CLIENT, PROXY, EGRESS, GAP, BROWSING
    BROWSING = a.source in BROWSER
    CLIENT = IMPERSONATE.get(a.source)
    PROXY, EGRESS = egress_proxy(a.egress) if a.egress else (None, None)
    shard, nshard = map(int, a.shard.split("/"))
    if a.probe:
        import glob
        seed = sorted(glob.glob(f"10_seed/output/seed_{a.source}*.sqlite"))[0]
        url = sqlite3.connect(seed).execute("select url from store_pages order by random() limit 1").fetchone()[0]
        GAP = GAP_BY_SOURCE.get(a.source, 3.0)
        sys.exit(0 if get(url)[0] == 200 else 1)

    if a.set and not re.fullmatch(r"r\d+", a.set):
        raise SystemExit("--set takes r<N>")
    mine = f"10_seed/output/seed_{a.source}" + (f"_{a.set}" if a.set else "") + (f"_s{shard}" if nshard > 1 else "") + ".sqlite"
    con = sqlite3.connect(mine)
    con.executescript("""
      create table if not exists store_pages (url text primary key, listed real);
      create table if not exists pages_done (url text primary key, status int, fetched real, n_codes int, store_key text);
      create table if not exists codes (store_key text, code text, description text, page_url text, seen text, extra text,
                                        primary key (store_key, code));
      create table if not exists selectors (store_key text, name text, value text, primary key (store_key, name));
    """)
    rp = urllib.robotparser.RobotFileParser()
    st, body = get(base + "/robots.txt")
    rp.parse(body.decode("utf-8", "replace").splitlines() if st == 200 else [])
    try:
        gap = max(a.gap or GAP_BY_SOURCE.get(a.source, 3.0), float(rp.crawl_delay("*") or 0))
    except AttributeError:
        gap = a.gap or GAP_BY_SOURCE.get(a.source, 3.0)
    GAP = gap

    if nshard > 1 or a.set:
        import glob
        for f in sorted(glob.glob(f"10_seed/output/seed_{a.source}*.sqlite")):
            if os.path.abspath(f) == os.path.abspath(mine) or not re.fullmatch(rf"seed_{a.source}(_r\d+)?(_s\d+)?\.sqlite", os.path.basename(f)):
                continue
            s = sqlite3.connect(f)
            try:
                con.executemany("insert or ignore into store_pages values (?, ?)", s.execute("select url, listed from store_pages"))
                con.executemany("insert into pages_done values (?, ?, ?, ?, ?) on conflict(url) do update set "
                                "status=excluded.status, fetched=excluded.fetched, n_codes=excluded.n_codes, store_key=excluded.store_key "
                                "where excluded.fetched > pages_done.fetched",
                                s.execute("select url, status, fetched, n_codes, store_key from pages_done where status in (200, 404, 410)"))
            except sqlite3.OperationalError:
                pass
            s.close()
        con.commit()
    if not con.execute("select count(*) from store_pages").fetchone()[0]:
        pages = sitemap_pages(base, roots, pattern, rp)
        pages += [f"{base}/shop/{slug}" for slug in SEEDS.get(a.source, [])]
        con.executemany("insert or ignore into store_pages values (?, ?)", [(u, time.time()) for u in pages])
        con.commit()
    last = dict(con.execute("select url, fetched from pages_done"))
    con.execute("delete from pages_done where status not in (200, 404, 410) or fetched < ?", (time.time() - a.max_age_days * 86400,))
    con.commit()
    import zlib
    todo = [u for (u,) in con.execute("select url from store_pages where url not in (select url from pages_done) order by url")
            if nshard == 1 or zlib.crc32(u.encode()) % nshard == shard]
    todo.sort(key=lambda u: last.get(u, 0))
    total = con.execute("select count(*) from store_pages").fetchone()[0]
    print(f"{a.source}: {total} store pages, {len(todo)} to fetch, gap {gap} s", flush=True)
    if a.list_only:
        return
    if a.limit:
        todo = todo[: a.limit]

    refusals = 0
    key_rx = re.compile(pattern)
    t_start = time.time()
    while todo:
        if a.max_minutes and time.time() - t_start > a.max_minutes * 60:
            break
        url = todo.pop(0)
        i = con.execute("select count(*) from pages_done").fetchone()[0]
        pass
        st, body = get(url)
        if st in (403, 406, 429):
            refusals += 1
            print(f"refused {st} at {url}", flush=True)
            if refusals >= MAX_REFUSALS:
                print(f"stopping: {MAX_REFUSALS} refusals in a row", flush=True)
                break
            backoff.wait(a.source)
            continue
        backoff.ok(a.source)
        refusals = 0
        html = body.decode("utf-8", "replace") if st == 200 else ""
        key = extract.store_key(urllib.parse.unquote(key_rx.match(url).group(key_group))) if key_group else None
        res = extract.extract(html, a.source, key) if html else {"codes": [], "store_host": None, "selectors": {}}
        for rurl, _label in extract.reveals(html, a.source, base) if html else []:
            pass
            rst, rbody = get(rurl)
            got = extract.reveal_code(a.source, rbody) if rst == 200 else None
            if got:
                res["codes"].append(got)
                if got.get("store_host") and not key:
                    key = extract.store_key(got["store_host"])
        if not key and res["store_host"] and a.source != "coupons_com":
            key = extract.store_key(res["store_host"])
        if not key:
            key = "slug:" + re.sub(r"-coupons$", "", url.rstrip("/").rsplit("/", 1)[-1])
        day = time.strftime("%Y-%m-%d")
        if key:
            con.executemany("insert or replace into codes values (?,?,?,?,?,?)",
                            [(key, c["code"], c.get("description"), url, day, c.get("extra")) for c in res["codes"]])
            con.executemany("insert or replace into selectors values (?,?,?)", [(key, n, v) for n, v in res["selectors"].items()])
        con.execute("insert or replace into pages_done values (?,?,?,?,?)", (url, st, time.time(), len(res["codes"]), key))
        if a.source == "honey" and html:
            new = {f"{base}/shop/{m}" for m in LINK_RX.findall(extract.unescape(html)) if m not in NOT_STORE_SLUGS}
            have = {u for (u,) in con.execute("select url from store_pages")}
            fresh = sorted(new - have)
            con.executemany("insert or ignore into store_pages values (?, ?)", [(u, time.time()) for u in fresh])
            todo.extend(u for u in fresh if nshard == 1 or zlib.crc32(u.encode()) % nshard == shard)
        con.commit()
        if i % 200 == 0:
            n = con.execute("select count(*) from codes").fetchone()[0]
            print(f"{i + 1}/{len(todo)} pages; {n} codes stored", flush=True)
    n = con.execute("select count(*) from codes").fetchone()[0]
    left = len(todo)
    print(f"remaining {left}", flush=True)
    print(f"done: {n} codes stored from {con.execute('select count(*) from pages_done').fetchone()[0]} pages", flush=True)


if __name__ == "__main__":
    main()
