#!/bin/bash

set -euo pipefail

repo_dir="${T3CODE_CUSTOM_REPO:-/Users/tf-work/Desktop/t3code-custom}"
state_dir="${T3CODE_CUSTOM_UPDATER_HOME:-/Users/tf-work/.t3/custom-updater}"
vp_bin="${T3CODE_CUSTOM_VP_BIN:-/Users/tf-work/.vite-plus/bin/vp}"
userdata_dir="${T3CODE_CUSTOM_USERDATA:-/Users/tf-work/.t3/userdata}"
runtime_state="$userdata_dir/server-runtime.json"
destination="${T3CODE_CUSTOM_DESTINATION:-/Applications/T3 Code Custom.app}"
custom_bundle_id="com.taufeeque.t3code-custom"
official_bundle_id="com.t3tools.t3code"
signing_identity="${T3CODE_CUSTOM_SIGNING_IDENTITY:-0DE3E575AAF08266CD28947FB1C7D11DF6C8C55C}"
mode="${1:---update}"

mkdir -p "$state_dir" "$state_dir/builds" "$state_dir/backups"

log() {
  printf '%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"
}

read_state() {
  local path="$1"
  if [[ -f "$path" ]]; then
    tr -d '[:space:]' < "$path"
  fi
}

read_database() {
  local database="$1" query="$2"
  # A read-only connection cannot create the WAL index. Its absence means no process has the
  # database open, so reading it as immutable is safe.
  if [[ -f "$database-shm" ]]; then
    sqlite3 -readonly "$database" "$query"
  else
    sqlite3 "file:$database?mode=ro&immutable=1" "$query"
  fi
}

active_session_count() {
  # Orchestration V2 keeps its state in statev2.sqlite, seeded once from state.sqlite.
  local database="$userdata_dir/statev2.sqlite"
  if [[ ! -f "$database" ]]; then
    database="$userdata_dir/state.sqlite"
  fi
  if [[ ! -f "$database" ]]; then
    printf '0\n'
    return
  fi
  # V2 tracks live work as runs; builds before V2 only have the session table.
  if [[ -n "$(read_database "$database" \
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_v2_projection_runs';")" ]]; then
    read_database "$database" \
      "SELECT COUNT(*) FROM orchestration_v2_projection_runs WHERE status IN ('preparing', 'starting', 'running', 'waiting');"
  else
    read_database "$database" \
      "SELECT COUNT(*) FROM projection_thread_sessions WHERE status IN ('starting', 'running');"
  fi
}

application_is_running() {
  local bundle_id="$1"
  [[ "$(osascript -e "application id \"$bundle_id\" is running" 2>/dev/null || printf 'false\n')" == "true" ]]
}

server_is_running() {
  # A server killed at the end of its shutdown grace leaves its runtime state behind.
  local pid=""
  if [[ -f "$runtime_state" ]]; then
    pid="$(sed -n 's/.*"pid": *\([0-9][0-9]*\).*/\1/p' "$runtime_state" 2>/dev/null || true)"
  fi
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

t3_is_running() {
  server_is_running || application_is_running "$custom_bundle_id" || application_is_running "$official_bundle_id"
}

install_staged_app() {
  local commit="$1"
  local restart_after_install="$2"
  local staged_app="$state_dir/builds/$commit/T3 Code Custom.app"

  if [[ ! -d "$staged_app" ]]; then
    log "No staged T3 Code Custom build is available at ${commit:0:12}."
    return 1
  fi
  if t3_is_running; then
    log "T3 is still running; installation deferred until Taufeeque quits it manually."
    return 0
  fi

  local backup_path=""
  if [[ -d "$destination" ]]; then
    backup_path="$state_dir/backups/$(date -u +%Y%m%dT%H%M%SZ)-T3 Code Custom.app"
    mv "$destination" "$backup_path"
  fi

  if ! ditto "$staged_app" "$destination"; then
    if [[ -n "$backup_path" && -d "$backup_path" ]]; then
      mv "$backup_path" "$destination"
    fi
    log "Installation failed; the previous app was restored."
    return 1
  fi
  codesign --verify --deep --strict "$destination"
  printf '%s\n' "$commit" > "$state_dir/installed-commit"
  rm -f "$state_dir/idle-since"
  log "Installed T3 Code Custom at ${commit:0:12}."

  if [[ "$restart_after_install" == "true" ]]; then
    open -b "$custom_bundle_id"
    log "Restarted T3 Code Custom."
  fi
}

# The LaunchAgent starts this mode when the server writes its runtime state, at launch, so the
# install does not depend on the server living long enough to delete that file on quit.
if [[ "$mode" == "--after-app-exit" ]]; then
  while t3_is_running; do
    sleep 2
  done
fi

installed_commit="$(read_state "$state_dir/installed-commit")"
built_commit="$(read_state "$state_dir/built-commit")"

if [[ "$mode" == "--status" ]]; then
  desired_commit="$(git -C "$repo_dir" ls-remote origin refs/heads/custom | awk '{print $1}')"
  if [[ -z "$desired_commit" ]]; then
    log "No custom branch was found on origin."
    exit 1
  fi
  active_sessions="$(active_session_count)"
  app_installed=false
  if [[ -d "$destination" ]]; then
    app_installed=true
  fi
  printf '%s\n' "desired_commit=$desired_commit"
  printf '%s\n' "built_commit=${built_commit:-none}"
  printf '%s\n' "installed_commit=${installed_commit:-none}"
  printf '%s\n' "active_sessions=$active_sessions"
  printf '%s\n' "app_installed=$app_installed"
  exit 0
fi

lock_dir="$state_dir/update.lock"
if ! mkdir "$lock_dir" 2>/dev/null; then
  log "Another updater process is already running."
  exit 0
fi
trap 'rmdir "$lock_dir" 2>/dev/null || true' EXIT

if [[ "$mode" == "--after-app-exit" ]]; then
  if [[ -z "$built_commit" ]]; then
    log "No staged T3 Code Custom build is ready to install."
    exit 0
  fi
  if [[ "$installed_commit" == "$built_commit" && -d "$destination" ]]; then
    log "T3 Code Custom is already current at ${built_commit:0:12}."
    exit 0
  fi
  install_staged_app "$built_commit" true
  exit 0
fi

desired_commit="$(git -C "$repo_dir" ls-remote origin refs/heads/custom | awk '{print $1}')"
if [[ -z "$desired_commit" ]]; then
  log "No custom branch was found on origin."
  exit 1
fi

if [[ "$installed_commit" == "$desired_commit" && -d "$destination" ]]; then
  log "T3 Code Custom is already current at ${desired_commit:0:12}."
  exit 0
fi

# Tracked changes only. The desktop build drops generated files into the
# checkout, and counting those as local changes let the updater's own output
# block every later run.
if [[ -n "$(git -C "$repo_dir" status --porcelain --untracked-files=no)" ]]; then
  log "The custom checkout has local changes; refusing to update it automatically."
  exit 1
fi
if [[ "$(git -C "$repo_dir" branch --show-current)" != "custom" ]]; then
  log "The custom checkout is not on the custom branch; refusing to switch it automatically."
  exit 1
fi

git -C "$repo_dir" fetch origin custom
git -C "$repo_dir" merge --ff-only origin/custom

build_dir="$state_dir/builds/$desired_commit"
staged_app="$build_dir/T3 Code Custom.app"
if [[ "$built_commit" != "$desired_commit" || ! -d "$staged_app" ]]; then
  attempt_dir="$(mktemp -d "$state_dir/build-attempt.XXXXXX")"
  mount_dir="$(mktemp -d "$state_dir/mount.XXXXXX")"
  mounted=false
  cleanup_attempt() {
    if [[ "$mounted" == "true" ]]; then
      hdiutil detach "$mount_dir" -quiet 2>/dev/null || true
    fi
    rmdir "$mount_dir" 2>/dev/null || true
    if [[ -d "$attempt_dir" ]]; then
      rm -rf "$attempt_dir"
    fi
  }
  trap 'cleanup_attempt; rmdir "$lock_dir" 2>/dev/null || true' EXIT

  log "Building T3 Code Custom at ${desired_commit:0:12}."
  (
    cd "$repo_dir"
    # The packaged build installs outside the repo, where only a global vp of the repo's version manages pnpm.
    "$vp_bin" upgrade --silent "$(sed -n 's/^  vite-plus: \([0-9][^ ]*\)$/\1/p' pnpm-workspace.yaml)"
    # Without a TTY, pnpm only replaces node_modules after a layout change when CI is set.
    CI=true "$vp_bin" install --frozen-lockfile
    env -u GITHUB_REPOSITORY \
      T3CODE_DESKTOP_UPDATE_REPOSITORY="" \
      T3CODE_DESKTOP_OUTPUT_DIR="$attempt_dir" \
      "$vp_bin" run dist:desktop:dmg:arm64
  )

  dmg_path="$(find "$attempt_dir" -maxdepth 1 -type f -name 'T3-Code-Custom-*.dmg' -print -quit)"
  if [[ -z "$dmg_path" ]]; then
    log "The build completed without producing the custom DMG."
    exit 1
  fi
  hdiutil attach "$dmg_path" -nobrowse -readonly -mountpoint "$mount_dir" -quiet
  mounted=true
  source_app="$mount_dir/T3 Code Custom.app"
  if [[ ! -d "$source_app" ]]; then
    log "The DMG does not contain T3 Code Custom.app."
    exit 1
  fi

  mkdir -p "$build_dir"
  ditto "$source_app" "$staged_app"
  if ! security find-identity -v -p codesigning | grep -Fq "$signing_identity"; then
    log "The stable T3 Code Custom signing identity is unavailable: $signing_identity"
    exit 1
  fi
  codesign --force --deep --sign "$signing_identity" "$staged_app"
  codesign --verify --deep --strict "$staged_app"
  designated_requirement="$(codesign -d -r- "$staged_app" 2>&1)"
  signing_identity_lower="$(printf '%s' "$signing_identity" | tr '[:upper:]' '[:lower:]')"
  if [[ "$designated_requirement" != *"identifier \"$custom_bundle_id\""* ]] ||
    [[ "$designated_requirement" != *"certificate root = H\"$signing_identity_lower\""* ]]; then
    log "The staged app does not carry the expected stable designated requirement."
    exit 1
  fi
  actual_bundle_id="$(defaults read "$staged_app/Contents/Info" CFBundleIdentifier)"
  if [[ "$actual_bundle_id" != "$custom_bundle_id" ]]; then
    log "Unexpected bundle id: $actual_bundle_id"
    exit 1
  fi
  printf '%s\n' "$desired_commit" > "$state_dir/built-commit"
  built_commit="$desired_commit"
  cleanup_attempt
  trap 'rmdir "$lock_dir" 2>/dev/null || true' EXIT
fi

active_sessions="$(active_session_count)"
if (( active_sessions > 0 )); then
  rm -f "$state_dir/idle-since"
  log "Build is ready, but $active_sessions provider session(s) are active. Installation deferred."
  exit 0
fi
now_epoch="$(date +%s)"
idle_since="$(read_state "$state_dir/idle-since")"
if [[ -z "$idle_since" ]]; then
  printf '%s\n' "$now_epoch" > "$state_dir/idle-since"
  log "No sessions are active. Installation will proceed on the next check after the idle grace period."
  exit 0
fi
if (( now_epoch - idle_since < 600 )); then
  log "Waiting for the 10-minute idle grace period before restarting T3 Code."
  exit 0
fi

install_staged_app "$desired_commit" false
