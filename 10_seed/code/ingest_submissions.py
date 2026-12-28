#!/usr/bin/env python3
import json
import os
import re
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TITLE_RX = re.compile(r"^code: ([a-z0-9.-]+\.[a-z]{2,}) ([A-Z0-9][A-Z0-9_-]{2,31})$")
REPO = "bryceaspringfield/open-coupons"


def main():
    issues = json.loads(subprocess.run(["gh", "issue", "list", "-R", REPO, "--state", "open", "--limit", "1000", "--search", "code: in:title",
                                        "--json", "number,title,createdAt,author"], check=True, capture_output=True, text=True).stdout)
    path = os.path.join(ROOT, "10_seed/output/shared_codes.tsv")
    have = set()
    if os.path.exists(path):
        with open(path) as f:
            have = {tuple(line.split("\t")[:2]) for line in f}
    per_author = {}
    for i in issues:
        m = TITLE_RX.fullmatch(i["title"])
        who = i["author"]["login"]
        per_author[who] = per_author.get(who, 0) + 1
        if not m or per_author[who] > 20:
            continue
        if m.groups() not in have:
            with open(path, "a") as f:
                f.write("\t".join((*m.groups(), i["createdAt"][:10])) + "\n")
            have.add(m.groups())
        subprocess.run(["gh", "issue", "close", str(i["number"]), "-R", REPO, "-c", "Added to the code database at its next build."], check=True)


if __name__ == "__main__":
    main()
