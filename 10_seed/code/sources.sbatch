#!/bin/bash
#SBATCH -J coupons_seed_sources
#SBATCH -c 2
#SBATCH --mem=8G
#SBATCH -t 23:00:00
#SBATCH -o .temp/slurm/%x_%j.out
set -e
for s in honey simplycodes capital_one_shopping couponfollow coupons_com retailmenot groupon promocodes_com; do
  ~/.conda/envs/browser/bin/python 10_seed/code/harvest.py "$s" --max-age-days 0.9 --max-minutes 1320 > ".temp/slurm/source_$s.log" 2>&1 &
done
wait
bash 10_seed/code/publish.sh
