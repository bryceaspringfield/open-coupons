#!/bin/bash
end=$(($(date +%s) + ${1:-600} * 60))
PY=~/.conda/envs/browser/bin/python
left() { $PY 10_seed/code/harvest.py simplycodes --set r1230 --max-age-days 0.9 --list-only | sed -n 's/.* \([0-9]*\) to fetch.*/\1/p'; }
pass=0
before=$(left)
while [ "${before:-0}" -gt 0 ] && [ "$(date +%s)" -lt "$end" ]; do
  pass=$((pass+1))
  lines=""
  for e in direct $(cut -f1 ~/.cache/wb_broker/egresses.d/* | sort -u | command grep -v '^proton'); do
    opt="--egress $e"; [ "$e" = direct ] && opt=""
    timeout 90 $PY 10_seed/code/harvest.py simplycodes $opt --probe > /dev/null 2>&1 && lines="$lines $e"
  done
  n=$(echo $lines | wc -w)
  [ "$n" -gt 0 ] || { echo "no egress answers simplycodes.com" >&2; exit 1; }
  echo "pass $pass: $before pages, $n egresses:$lines"
  i=0
  for e in $lines; do
    opt="--egress $e"; [ "$e" = direct ] && opt=""
    log=".temp/slurm/source_simplycodes_$e.log"
    [ $pass = 1 ] && : > "$log"
    $PY 10_seed/code/harvest.py simplycodes $opt --shard $i/$n --set r1230 --max-age-days 0.9 --max-minutes 30 >> "$log" 2>&1 &
    i=$((i+1))
  done
  wait
  after=$(left)
  [ "${after:-0}" -lt "$before" ] || { echo "pass $pass fetched nothing: $after pages left" >&2; exit 1; }
  before=$after
done
echo "after $pass passes: ${before:-0} pages left"
