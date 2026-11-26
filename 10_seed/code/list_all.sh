#!/bin/bash
cd "${SLURM_SUBMIT_DIR:-$(dirname "$0")/..}"
for s in honey capital_one_shopping coupons_com promocodes_com; do python3 10_seed/code/harvest.py $s --list-only & done
wait
