#!/bin/bash
#SBATCH -J coupons_ext_test
#SBATCH -c 1
#SBATCH --mem=4G
#SBATCH -t 20
#SBATCH -o .temp/slurm/%x_%j.out
S=/tmp/coupons_test_$SLURM_JOB_ID
PY=~/.conda/envs/browser/bin/python
$PY 20_extension/code/tests/run_tests.py 20_extension/code/extension "$S/chromium"; rc1=$?
LD_LIBRARY_PATH=$HOME/.cache/local_llm/stdcxx${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH} $PY 20_extension/code/tests/run_firefox.py 20_extension/code/extension "$S/firefox"; rc2=$?
rm -rf "$S"
exit $((rc1 + rc2))
