#!/bin/bash
#SBATCH -J coupons_seed_refresh
#SBATCH -c 2
#SBATCH --mem=8G
#SBATCH -t 6:00:00
#SBATCH -o .temp/slurm/%x_%j.out
set -e
~/.conda/envs/browser/bin/python 10_seed/code/storefront.py --workers 32
bash 10_seed/code/publish.sh
