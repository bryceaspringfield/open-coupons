#!/bin/bash
set -e
mkdir -p .temp
exec 9> .temp/publish.lock
flock 9
PY=~/.conda/envs/browser/bin/python
$PY 10_seed/code/ingest_submissions.py
$PY 10_seed/code/build_db.py
git add 99_overall/writeup/site/data 20_extension/code/extension/data
git diff --cached --quiet || git commit -qm "Code database refreshed"
git push -q
git fetch -q origin gh-pages
tree=$(git rev-parse HEAD:99_overall/writeup/site)
git push -q origin "$(git commit-tree "$tree" -p origin/gh-pages -m 'Publish the code database')":refs/heads/gh-pages
