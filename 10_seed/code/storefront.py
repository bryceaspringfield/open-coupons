#!/usr/bin/env python3
import argparse
import concurrent.futures
import glob
import json
import os
import re
import sqlite3
import time
import zlib

from curl_cffi import requests

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TEXT_RX = re.compile(r"""\b(?:[Cc]ode|CODE)\b\s*[:\-–]?\s*["“']?([A-Z][A-Z0-9]{3,19})\b""")
DATA_RX = [re.compile(r'(?:promoCode|couponCode|promo_code|coupon_code|discountCode)\\*"\s*:\s*\\*"([A-Z][A-Z0-9]{3,19})\\*"'),
           re.compile(r'(?:[Pp]romo_?[Cc]ode|[Cc]oupon_?[Cc]ode)[^\n]{0,60}?\bcode\\*"\s*:\s*\\*"([A-Z][A-Z0-9]{3,19})\\*"')]
NOT_CODE = {"APPLY", "APPLIED", "CODE", "CODES", "COUPON", "PROMO", "REMOVE", "DISCOUNT", "SAVE", "OFFER", "HERE", "NONE", "NULL",
            "BELOW", "ABOVE", "REQUIRED", "INVALID", "AREA", "HTML", "FREE", "SHIPPING", "YOUR", "THIS"}


def page_codes(html):
    text = re.sub(r"<[^>]+>", " ", re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", html))
    found = TEXT_RX.findall(text)
    for rx in DATA_RX:
        found += rx.findall(html)
    return [c for c in dict.fromkeys(found) if c not in NOT_CODE][:20]


def fetch(store):
    for url in (f"https://www.{store}/", f"https://{store}/"):
        try:
            r = requests.get(url, impersonate="safari", timeout=30)
        except Exception:
            continue
        if r.status_code == 200:
            return store, url, 200, page_codes(r.text[:6_000_000])
    return store, f"https://{store}/", -1, []


def listed_stores():
    out = set()
    for p in glob.glob(os.path.join(ROOT, "99_overall/writeup/site/data/shards/*.json")):
        with open(p) as f:
            out.update(json.load(f)["domains"])
    return sorted(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("stores", nargs="*")
    ap.add_argument("--shard", default="0/1")
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--max-age-days", type=float, default=6)
    a = ap.parse_args()
    shard, n = map(int, a.shard.split("/"))
    name = "seed_storefront" + (f"_s{shard}" if n > 1 else "") + ".sqlite"
    con = sqlite3.connect(os.path.join(ROOT, "10_seed/output", name))
    con.executescript("""
      create table if not exists pages_done (url text primary key, status int, fetched real, n_codes int, store_key text);
      create table if not exists codes (store_key text, code text, description text, page_url text, seen text, extra text,
                                        primary key (store_key, code));
    """)
    done = {k for (k,) in con.execute("select store_key from pages_done where status = 200 and fetched > ?",
                                      (time.time() - a.max_age_days * 86400,))}
    todo = a.stores or [s for s in listed_stores() if s not in done and zlib.crc32(s.encode()) % n == shard]
    day = time.strftime("%Y-%m-%d")
    with concurrent.futures.ThreadPoolExecutor(a.workers) as pool:
        for i, (store, url, st, codes) in enumerate(pool.map(fetch, todo), 1):
            con.execute("delete from pages_done where store_key = ?", (store,))
            con.execute("insert or replace into pages_done values (?,?,?,?,?)", (url, st, time.time(), len(codes), store))
            if st == 200:
                con.execute("delete from codes where store_key = ?", (store,))
                con.executemany("insert or replace into codes values (?,?,?,?,?,?)",
                                [(store, c, "Shown on the store's front page", url, day, None) for c in codes])
            if i % 100 == 0 or i == len(todo):
                con.commit()
                print(f"{i}/{len(todo)}", flush=True)
            if a.stores:
                print(store, st, codes)
    con.commit()


if __name__ == "__main__":
    main()
