#!/bin/bash
minutes=${1:-600}
PY=~/.conda/envs/browser/bin/python
for pass in 1 2; do
  lines=""
  for e in direct $(cut -f1 ~/.cache/wb_broker/egresses.d/* | sort -u | command grep -v '^proton'); do
    opt="--egress $e"; [ "$e" = direct ] && opt=""
    timeout 90 $PY 10_seed/code/harvest.py simplycodes $opt --probe > /dev/null 2>&1 && lines="$lines $e"
  done
  n=$(echo $lines | wc -w)
  [ "$n" -gt 0 ] || { echo "no egress answers simplycodes.com" >&2; exit 1; }
  echo "pass $pass: $n egresses:$lines"
  i=0
  for e in $lines; do
    opt="--egress $e"; [ "$e" = direct ] && opt=""
    log=".temp/slurm/source_simplycodes_$e.log"
    [ $pass = 1 ] && : > "$log"
    $PY 10_seed/code/harvest.py simplycodes $opt --shard $i/$n --set r1230 --max-age-days 0.9 --max-minutes "$minutes" >> "$log" 2>&1 &
    i=$((i+1))
  done
  wait
done
