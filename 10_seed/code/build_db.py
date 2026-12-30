#!/usr/bin/env python3
import collections
import datetime
import glob
import json
import os
import re
import sqlite3

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SOURCE_URLS = {
    "honey": "https://www.joinhoney.com",
    "capital_one_shopping": "https://capitaloneshopping.com",
    "coupons_com": "https://www.coupons.com",
    "promocodes_com": "https://www.promocodes.com",
    "simplycodes": "https://simplycodes.com",
    "retailmenot": "https://www.retailmenot.com",
    "groupon": "https://www.groupon.com/coupons",
    "couponfollow": "https://couponfollow.com",
    "shared": "codes users of the extension chose to share",
    "storefront": "codes shown on the store's own front page",
}


HONEY_SEL = {"pns_siteSelCartCodeBox": "input", "pns_siteSelCartCodeSubmit": "apply", "pns_siteSelCartTotalPrice": "total"}
JQUERY_ONLY = re.compile(r":(contains|eq|gt|lt|first|last|even|odd|hidden|checkbox|text|button|input|selected|animated|header)\b")


def css_only(sel):
    parts, depth, cur = [], 0, ""
    for ch in sel:
        depth += ch == "("
        depth -= ch == ")"
        if ch == "," and depth == 0:
            parts.append(cur); cur = ""
        else:
            cur += ch
    parts.append(cur)
    keep = [p.replace(":visible", "").strip() for p in parts]
    keep = [p for p in keep if p and not JQUERY_ONLY.search(p)]
    return ", ".join(keep) or None


def selectors():
    out = collections.defaultdict(dict)
    path = os.path.join(ROOT, "10_seed", "output", "seed_honey.sqlite")
    if os.path.exists(path):
        for key, name, value in sqlite3.connect(path).execute("select store_key, name, value from selectors"):
            v = css_only(value) if name in HONEY_SEL else None
            if v:
                out[key][HONEY_SEL[name]] = v
    return {k: v for k, v in out.items() if "input" in v}


N_SHARDS = 64
SINGLE_USE = re.compile(r"single[- ]use|one[- ]time (use )?code", re.I)


PCT = re.compile(r"(\d{1,2})\s?%\s*(?:off|discount|savings?\b)|sav(?:e|ing)\s+(?:up to\s+)?(\d{1,2})\s?%", re.I)
AMT = re.compile(r"[$£€]\s?(\d{1,4}(?:\.\d\d)?)\s*(?:off|discount)|sav(?:e|ing)\s+(?:up to\s+)?[$£€]\s?(\d{1,4}(?:\.\d\d)?)", re.I)
EXTRA = re.compile(r"free|bogo|buy (one|\d)|gift|bonus|cash ?back|reward", re.I)


def saving(desc):
    if not desc or EXTRA.search(desc):
        return None
    out = {k: max(float(a or b) for a, b in found) for k, found in (("p", PCT.findall(desc)), ("a", AMT.findall(desc))) if found}
    return out or None


def shard_of(domain):
    h = 0x811C9DC5
    for b in domain.encode("utf-8"):
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return h % N_SHARDS


def main():
    today = datetime.date.today().isoformat()
    rows, stats = [], collections.Counter()
    for path in sorted(glob.glob(os.path.join(ROOT, "10_seed", "output", "seed_*.sqlite"))):
        src = re.match(r"seed_(.+?)(?:_r\d+)?(?:_s\d+)?\.sqlite", os.path.basename(path)).group(1)
        con = sqlite3.connect(path)
        for key, code, desc, page, seen, extra in con.execute("select store_key, code, description, page_url, seen, extra from codes"):
            exp = re.search(r"expires=(\d{4}-\d{2}-\d{2})", extra or "")
            if exp and exp.group(1) < today:
                stats[src, "expired"] += 1
                continue
            if SINGLE_USE.search(desc or ""):
                stats[src, "single use"] += 1
                continue
            rows.append((src, key, code, desc, seen))
        con.close()
    shared = os.path.join(ROOT, "10_seed", "output", "shared_codes.tsv")
    if os.path.exists(shared):
        for line in open(shared):
            parts = line.rstrip("\n").split("\t")
            if len(parts) >= 3 and not line.startswith("#"):
                rows.append(("shared", parts[0].lower(), parts[1], None, parts[2]))

    keys = {k for _, k, *_ in rows if not k.startswith("slug:")}
    by_label = collections.defaultdict(set)
    for k in keys:
        by_label[k.split(".")[0]].add(k)

    stores = collections.defaultdict(dict)
    for src, key, code, desc, seen in rows:
        if key.startswith("slug:"):
            cands = by_label.get(key[5:].replace("-", ""), set()) | by_label.get(key[5:], set())
            if len(cands) == 1:
                key = next(iter(cands))
            elif not cands:
                key = key[5:].replace("-", "") + ".com"
                stats[src, "slug guessed .com"] += 1
            else:
                stats[src, "slug ambiguous"] += 1
                continue
        rec = stores[key].setdefault(code.upper(), {"c": code, "d": None, "s": [], "seen": seen})
        if src not in rec["s"]:
            rec["s"].append(src)
        rec["d"] = rec["d"] or desc
        rec["seen"] = max(rec["seen"] or "", seen or "")
        stats[src, "kept"] += 1

    domains = {}
    for key in sorted(stores):
        recs = list(stores[key].values())
        recs.sort(key=lambda r: (bool({"storefront", "shared"} & set(r["s"])), r["seen"] or "", len(r["s"])), reverse=True)
        domains[key] = [{k: v for k, v in dict(r, v=saving(r["d"])).items() if v} for r in recs]
    n_codes = sum(len(v) for v in domains.values())
    sel = selectors()
    db = {"generated": today, "stores": len(domains), "codes": n_codes,
          "sources": {s: SOURCE_URLS.get(s, s) for s in sorted({r[0] for r in rows})}, "domains": domains,
          "selectors": {k: v for k, v in sel.items() if k in domains}}
    meta = {k: v for k, v in db.items() if k not in ("domains", "selectors")}
    meta["shards"] = N_SHARDS
    parts = [{"domains": {}, "selectors": {}} for _ in range(N_SHARDS)]
    for key, recs in domains.items():
        parts[shard_of(key)]["domains"][key] = recs
    for key, v in db["selectors"].items():
        parts[shard_of(key)]["selectors"][key] = v
    size = 0
    for out in ("20_extension/code/extension/data", "99_overall/writeup/site/data"):
        d = os.path.join(ROOT, out)
        os.makedirs(os.path.join(d, "shards"), exist_ok=True)
        for name, obj in [("index.json", meta)] + [(f"shards/{i}.json", part) for i, part in enumerate(parts)]:
            p = os.path.join(d, name)
            tmp = f"{p}.{os.getpid()}.tmp"
            with open(tmp, "w") as f:
                json.dump(obj, f, separators=(",", ":"), ensure_ascii=False)
            if os.path.getsize(tmp) > 0:
                size += os.path.getsize(tmp)
                os.replace(tmp, p)
    for src in sorted({s for s, _ in stats}):
        print(src, {k: v for (s, k), v in stats.items() if s == src})
    print(f"selectors for {len(db['selectors'])} stores")
    print(f"database: {len(domains)} stores, {n_codes} codes, {size // 2} bytes in {N_SHARDS} shards")


if __name__ == "__main__":
    main()
