#!/bin/bash
#SBATCH -J coupons_seed_refresh
#SBATCH -c 2
#SBATCH --mem=8G
#SBATCH -t 6:00:00
#SBATCH -o .temp/slurm/%x_%j.out
set -e
PY=~/.conda/envs/browser/bin/python
$PY 10_seed/code/storefront.py --workers 32
$PY 10_seed/code/ingest_submissions.py
$PY 10_seed/code/build_db.py
git add 99_overall/writeup/site/data 20_extension/code/extension/data
git diff --cached --quiet || git commit -qm "Code database refreshed: front pages and user submissions"
git push -q
bash 10_seed/code/publish.sh
