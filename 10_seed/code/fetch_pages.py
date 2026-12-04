#!/usr/bin/env python3
import argparse
import concurrent.futures as cf
import os
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
from collections import defaultdict

sys.path.insert(0, os.path.expanduser("~/.claude/skills/efficiency"))
import backoff

UA = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"
lock = threading.Lock()


IMPERSONATE = None


def get(url, timeout=40):
    if IMPERSONATE:
        from curl_cffi import requests as creq
        try:
            r = creq.get(url, impersonate=IMPERSONATE, timeout=timeout)
            return r.status_code, r.content[:8_000_000]
        except Exception as e:
            return -1, str(e).encode()[:300]
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/json;q=0.9,*/*;q=0.8",
                                               "Accept-Language": "en-US,en;q=0.8"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read(8_000_000)
    except urllib.error.HTTPError as e:
        return e.code, b""
    except Exception as e:
        return -1, str(e).encode()[:300]


def host_worker(host, urls, db_path, gap):
    con = sqlite3.connect(db_path, timeout=60)
    base = f"https://{host}"
    rp = urllib.robotparser.RobotFileParser()
    st, body = get(base + "/robots.txt")
    rp.parse(body.decode("utf-8", "replace").splitlines() if st == 200 else [])
    try:
        delay = rp.crawl_delay("*") or 0
    except AttributeError:
        delay = 0
    wait = max(gap, float(delay))
    refusals = done = 0
    for url in urls:
        backoff.paced(host, wait)
        code, data = get(url)
        with lock:
            con.execute("insert or replace into pages values (?,?,?,?)", (url, code, time.time(), data))
            con.commit()
        done += 1
        backoff.result(host, code == 200, refused=code in (403, 429), lo=float(delay))
        if code in (403, 429):
            refusals += 1
            if refusals >= 2:
                break
    con.close()
    return host, done, refusals


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("urls")
    ap.add_argument("out")
    ap.add_argument("--gap", type=float, default=3.0)
    ap.add_argument("--impersonate", default=None, help="safari or chrome")
    a = ap.parse_args()
    global IMPERSONATE
    IMPERSONATE = a.impersonate
    con = sqlite3.connect(a.out)
    con.execute("create table if not exists pages (url text primary key, status int, fetched real, body blob)")
    have = {u for (u,) in con.execute("select url from pages where status = 200")}
    con.close()
    by_host = defaultdict(list)
    for line in open(a.urls):
        u = line.strip()
        if u and not u.startswith("#") and u not in have:
            by_host[urllib.parse.urlsplit(u).netloc].append(u)
    with cf.ThreadPoolExecutor(max(1, len(by_host))) as ex:
        for host, done, ref in ex.map(lambda kv: host_worker(kv[0], kv[1], a.out, a.gap), by_host.items()):
            print(f"{host}\tfetched={done}\trefusals={ref}", flush=True)


if __name__ == "__main__":
    main()
