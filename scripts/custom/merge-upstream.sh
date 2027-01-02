#!/usr/bin/env bash
# Merges upstream into a temporary branch of the fork, in two steps:
#   merge-upstream.sh merge [ref]   start the merge (default upstream/main); exits 1 and lists the
#                                   files to resolve by hand, if any
#   merge-upstream.sh finish        install, regenerate the generated files, commit the merge
# Git settings are passed per command, so a plain `git merge` still works as it always has.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

generated=(
  'apps/**/*.graphql.ts'
  'packages/**/*.graphql.ts'
  'packages/shared/src/htmlRender/assets.generated.ts'
)

# Generated files stay unmerged until `finish` rewrites them, so they never count as resolved here.
unresolved() {
  git diff --name-only --diff-filter=U -- . "${generated[@]/#/:(exclude,glob)}"
}

require_resolved() {
  local files
  files="$(unresolved)"
  if [[ -n "$files" ]]; then
    printf 'Resolve and stage these files, then run %s finish:\n%s\n' "$0" "$files" >&2
    exit 1
  fi
}

# A file staged with its conflict markers counts as merged to Git. Markers both sides of the
# merge already had, such as in a test's text, are fine.
require_no_markers() {
  local markers='^(<{7}|>{7}) ' files
  files="$(comm -13 \
    <({ git grep -lE "$markers" HEAD -- || true; git grep -lE "$markers" MERGE_HEAD -- || true; } |
      sed 's/^[^:]*://' | sort -u) \
    <(git grep --cached -lE "$markers" -- | sort || true))"
  if [[ -n "$files" ]]; then
    printf 'These files still have conflict markers:\n%s\n' "$files" >&2
    exit 1
  fi
}

merge() {
  local ref="${1:-upstream/main}"
  if [[ "$(git branch --show-current)" == "custom" ]]; then
    echo "Create a temporary branch first; custom only takes validated merges." >&2
    exit 1
  fi
  if [[ -n "$(git status --porcelain)" ]]; then
    echo "Commit or remove local changes first." >&2
    exit 1
  fi
  git \
    -c core.attributesFile="$PWD/scripts/custom/merge-upstream.gitattributes" \
    -c merge.t3-catalog.driver='node scripts/custom/merge-catalog.ts %O %A %B %P' \
    -c merge.t3-generated.driver='cp %B %A && false' \
    merge --no-ff --no-commit "$ref" || true
  if ! git rev-parse --quiet --verify MERGE_HEAD >/dev/null; then
    echo "No merge is in progress: $ref is already merged, or Git refused it." >&2
    exit 2
  fi
  require_resolved
}

finish() {
  git rev-parse --quiet --verify MERGE_HEAD >/dev/null || {
    echo "No merge is in progress." >&2
    exit 2
  }
  require_resolved
  require_no_markers
  vp install --frozen-lockfile
  vp run --filter @t3tools/source-control-github generate
  vp run --filter @t3tools/issue-tracker-linear generate
  vp run --filter t3 generate
  vp run html-render:generate
  local app
  for app in web mobile desktop; do
    (cd "apps/$app" && vp run i18n:generate)
  done
  # `gt generate` writes its own indentation.
  vp fmt apps/*/src/i18n/translations/*.json
  git add -- "${generated[@]/#/:(glob)}" 'apps/*/src/i18n/translations/*.json'
  if [[ -n "$(git diff --name-only; git ls-files --others --exclude-standard)" ]]; then
    echo "These changes are not staged, so the commit would not match what was checked:" >&2
    git status --short | grep -v '^[^ ?] ' >&2
    exit 1
  fi
  git commit -m "chore: merge upstream main"
}

case "${1:-}" in
  merge | finish) "$@" ;;
  *)
    sed -n '2,6s/^# //p' "$0" >&2
    exit 64
    ;;
esac
