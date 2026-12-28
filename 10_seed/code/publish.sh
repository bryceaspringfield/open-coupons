#!/bin/bash
set -e
git fetch -q origin gh-pages
tree=$(git rev-parse HEAD:99_overall/writeup/site)
git push -q origin "$(git commit-tree "$tree" -p origin/gh-pages -m 'Publish the code database')":refs/heads/gh-pages
