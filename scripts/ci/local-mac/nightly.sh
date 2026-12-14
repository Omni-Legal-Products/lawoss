#!/bin/bash
# Nočný macOS beh na izolovanom Macu (launchd, docs/testing/macos-local-runner.md).
# 1. Plná macOS kontrola hlavy dev (runtime, tests, package, RAM) cez serve-pr.py --nightly.
# 2. Alfa: obslúži dispatch alpha-macos-aarch64.yml s isolated_macos=true, ktorý operátor spustil
#    z rovnakej hlavy dev a ešte čaká na runner (serve-alpha.py).
# Beží zo skontrolovanej kópie dev, ktorú posúva len rýchlym posunom na origin/dev.
set -euo pipefail
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
REPO=Omni-Legal-Products/lawoss
cd "$(dirname "$0")/../../.."
test "$(git branch --show-current)" = dev
git diff --quiet && git diff --cached --quiet
git fetch -q origin dev
git merge -q --ff-only origin/dev
sha=$(gh api "repos/$REPO/git/ref/heads/dev" --jq .object.sha)
test "$sha" = "$(git rev-parse HEAD)"
state="$HOME/Library/Caches/sk.lawoss.ci"
mkdir -p -m 700 "$state"
echo "$(date '+%F %T') dev $sha"
if [ "$(cat "$state/nightly-last-sha" 2>/dev/null || true)" = "$sha" ]; then
  echo "Hlava dev už bola v noci overená, macOS kontrolu preskakujem."
else
  status=0
  python3 scripts/ci/local-mac/serve-pr.py --nightly 0 "$sha" || status=$?
  # Zapíše sa aj neúspech: chybu ukáže beh na GitHube a ranný CI súhrn, opakovanie by ju len zopakovalo.
  echo "$sha" > "$state/nightly-last-sha"
  echo "Nočná macOS kontrola skončila s kódom $status."
fi
me=$(gh api user --jq .id)
for run in $(gh api "repos/$REPO/actions/workflows/alpha-macos-aarch64.yml/runs?event=workflow_dispatch&branch=dev&head_sha=$sha&per_page=20" \
    --jq ".workflow_runs[] | select((.status == \"queued\" or .status == \"in_progress\") and .actor.id == $me) | .id"); do
  echo "Obsluhujem alfu, beh $run."
  python3 scripts/ci/local-mac/serve-alpha.py "$run" "$sha" || echo "Alfa $run skončila chybou."
done
