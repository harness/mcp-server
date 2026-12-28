#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
for version in v0 v1; do
  for model in claude-haiku-5-5 claude-sonnet-5-5; do
    for skills in off on; do
      uv run run_eval.py --version "$version" --model "$model" --skills "$skills" \
        --mode "${2:-compact}" --repeats 2 --tag "${1:-run}"
    done
  done
done
