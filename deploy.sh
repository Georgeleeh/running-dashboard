#!/usr/bin/env bash
# Keeps the server up to date by itself: when main has new commits on GitHub, build them, test them, back up, switch
# over, and go back if the new version doesn't work. See "Updating by itself" in the README.
#
#   ./deploy.sh            update now if there's anything new (what cron runs every 5 minutes)
#   ./deploy.sh install    start checking every 5 minutes      ./deploy.sh uninstall   stop for good
#   ./deploy.sh pause      stop updating for now               ./deploy.sh resume      carry on (and try again a version that failed)
#   ./deploy.sh back       go back to the version before, and stay there until there's a newer commit
#   ./deploy.sh status     what's running, and the latest from the log
#
# The new version is built from a separate copy of the code, so nothing you're running changes until its tests pass.
# Everything is inside main(), so bash has read the whole script before an update replaces this file.
set -uo pipefail

SERVICE=runlog
TRIES=3                     # a failed build may only be the network: try this many times before giving up on a commit

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1
  HERE=$PWD STATE=$PWD/.deploy
  mkdir -p "$STATE"
  case "${1:-run}" in
    run) lock; update ;;
    back) lock; back ;;
    install) install ;;
    uninstall) schedule "" && echo "It won't check for updates any more." ;;
    pause) touch "$STATE/paused"; echo "Paused. Start again with ./deploy.sh resume" ;;
    resume) rm -f "$STATE/paused" "$STATE/skip" "$STATE/tries"; echo "Updates are on again." ;;
    status) status ;;
    *) sed -n '2,11s/^# \{0,1\}//p' "$HERE/deploy.sh"; exit 2 ;;
  esac
}

log() {
  echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$STATE/log"
  if [ -t 1 ]; then echo "$*"; fi
}
name() { git log -1 --format='%h %s' "$1"; }
container() { docker compose ps -q "$SERVICE" 2>/dev/null; }

lock() {
  exec 9> "$STATE/lock"
  flock -n 9 || { [ ! -t 1 ] || echo "An update is already running."; exit 0; }
}

# A notification on your phone, sent by the app itself. Never stops an update.
tell() {
  log "$1: $2"
  docker compose exec -T "$SERVICE" python -c 'import sys, push; push.notify(sys.argv[1], sys.argv[2])' "$1" "$2" >> "$STATE/output" 2>&1 \
    || log "Couldn't send the notification"
}

# Is the running app answering, with its page and your data?
works() {
  local check='
import base64, urllib.request, config
key = base64.b64encode(f"{config.USER}:{config.PASSWORD or str()}".encode()).decode()
for path in ("/healthz", "/", "/api/review"):
    ask = urllib.request.Request("http://127.0.0.1:5050" + path, headers={"Authorization": "Basic " + key})
    assert urllib.request.urlopen(ask, timeout=20).status == 200, path
'
  local started until=$((SECONDS + 90))
  while [ $SECONDS -lt $until ]; do
    if docker compose exec -T "$SERVICE" python -c "$check" > "$STATE/check" 2>&1; then
      started=$(docker inspect -f '{{.State.StartedAt}}' "$(container)")
      sleep 5                                   # and still up a moment later, not restarting over and over
      [ "$(docker inspect -f '{{.State.Running}} {{.State.StartedAt}}' "$(container)")" = "true $started" ] && return 0
    fi
    sleep 3
  done
  cat "$STATE/check" >> "$STATE/output"
  docker compose logs --tail 40 "$SERVICE" >> "$STATE/output" 2>&1
  return 1
}

# Give up on a commit: it isn't tried again, only a newer one is.
give_up() { echo "$1" > "$STATE/skip"; }

update() {
  local old new image next tries was keep older
  [ ! -e "$STATE/paused" ] || { [ ! -t 1 ] || echo "Paused. Start again with ./deploy.sh resume"; return 0; }
  if [ -e "$STATE/switching" ]; then            # the power went, say, part way through switching over
    log "The last update was cut short, going back to start it again"
    restore "$(cat "$STATE/switching")" || { log "That didn't work. See .deploy/output"; return 1; }
    rm -f "$STATE/switching"
  fi
  if ! git fetch -q origin main 2> "$STATE/fetch"; then
    [ -e "$STATE/offline" ] || log "Couldn't reach GitHub: $(tail -1 "$STATE/fetch")"      # said once, not every 5 minutes
    touch "$STATE/offline"
    return 1
  fi
  rm -f "$STATE/offline"
  old=$(git rev-parse HEAD) new=$(git rev-parse origin/main)
  if [ "$old" = "$new" ] || [ "$(cat "$STATE/skip" 2>/dev/null)" = "$new" ]; then
    [ ! -t 1 ] || echo "Nothing new. Running $(name HEAD)"
    return 0
  fi
  : > "$STATE/output"

  # only ever move forwards along main, and never over changes made here
  if ! git diff --quiet HEAD || ! git merge-base --is-ancestor "$old" "$new"; then
    give_up "$new"
    tell "Run Log didn't update" "Files were changed on the server itself. Run git status there."
    return 1
  fi

  log "Updating to $(name "$new")"
  image=$(docker compose config --images "$SERVICE") || { log "docker-compose.yml can't be read"; return 1; }
  next=$image:next
  tmp=$(mktemp -d) || return 1
  trap 'rm -rf "$tmp"' EXIT
  chmod 755 "$tmp"
  git archive "$new" | tar -x -C "$tmp" || return 1
  chmod -R u=rwX,go=rX "$tmp"                    # readable in the container, whatever this shell's umask

  if ! docker build -q -t "$next" "$tmp" >> "$STATE/output" 2>&1; then
    tries=$(($(grep -cx "$new" "$STATE/tries" 2>/dev/null) + 1))
    echo "$new" >> "$STATE/tries"
    log "The build failed (try $tries of $TRIES)"
    if [ "$tries" -ge "$TRIES" ]; then
      give_up "$new"
      tell "Run Log didn't update" "The new version couldn't be built. The one you had is still running."
    fi
    return 1
  fi
  rm -f "$STATE/tries"

  # made-up data and no network: the tests never see your data folder
  if ! docker run --rm --network none -v "$tmp/tests:/app/tests:ro" "$next" python -m unittest discover tests >> "$STATE/output" 2>&1; then
    give_up "$new"
    tell "Run Log didn't update" "The new version failed its tests. The one you had is still running."
    return 1
  fi

  if ! docker compose exec -T "$SERVICE" python backup.py >> "$STATE/output" 2>&1; then
    give_up "$new"
    tell "Run Log didn't update" "It couldn't make a backup first. The version you had is still running."
    return 1
  fi

  was=$(container)
  keep=$(docker inspect -f '{{.Image}}' "$was") || { log "Run Log isn't running, so there'd be nothing to go back to"; return 1; }
  older=$(docker image inspect -f '{{.Id}}' "$image:previous" 2>/dev/null)
  docker tag "$keep" "$image:previous"
  echo "$old" > "$STATE/previous"
  echo "$old" > "$STATE/switching"
  git merge -q --ff-only "$new" >> "$STATE/output" 2>&1 || { log "Couldn't bring the code up to date"; return 1; }
  docker tag "$next" "$image" && docker rmi "$next" > /dev/null 2>&1
  docker compose up -d --no-build "$SERVICE" >> "$STATE/output" 2>&1

  if works; then
    rm -f "$STATE/switching"
    [ -z "$older" ] || [ "$older" = "$keep" ] || docker rmi "$older" > /dev/null 2>&1      # two versions are kept, not every one
    # nothing in the app itself changed (a README, say): no need to mention it
    if [ "$(container)" = "$was" ]; then log "Up to date: nothing in the app changed"
    else tell "Run Log updated" "$(git log -1 --format=%s "$new")"; fi
    return 0
  fi
  give_up "$new"
  log "The new version isn't working, going back"
  if restore "$old"; then
    rm -f "$STATE/switching"
    tell "Run Log went back" "The new version didn't work, so the one before is running again."
  else log "THE VERSION BEFORE ISN'T WORKING EITHER. See .deploy/output"; fi
  return 1
}

# Put back the version before: its code, and the very image that was running.
restore() {
  local image
  git diff --quiet HEAD && git reset -q --hard "$1" || return 1
  image=$(docker compose config --images "$SERVICE") || return 1
  docker tag "$image:previous" "$image" && docker compose up -d --no-build "$SERVICE" >> "$STATE/output" 2>&1 && works
}

back() {
  local now previous
  now=$(git rev-parse HEAD) previous=$(cat "$STATE/previous" 2>/dev/null)
  if [ -z "$previous" ] || [ "$previous" = "$now" ]; then echo "There's no earlier version kept to go back to."; return 1; fi
  if ! git diff --quiet HEAD; then echo "Files were changed on the server itself. Run git status first."; return 1; fi
  : > "$STATE/output"
  give_up "$(git rev-parse origin/main)"
  log "Going back to $(name "$previous")"
  if restore "$previous"; then log "Now running $(name HEAD). It stays there until there's a newer commit"
  else log "That version isn't working. See .deploy/output"; return 1; fi
}

# Change this script's line in your crontab, leaving the rest as it is. Your crontab is read in full before it's written,
# and how it was is kept in .deploy/crontab.before.
schedule() {
  local before others
  if ! before=$(crontab -l 2> "$STATE/cron"); then
    grep -qi "no crontab" "$STATE/cron" || { echo "Couldn't read your crontab, so it's been left alone."; return 1; }
    before=""
  fi
  printf '%s\n' "$before" > "$STATE/crontab.before"
  others=$(printf '%s\n' "$before" | grep -vF "$HERE/deploy.sh")
  printf '%s\n' "$others" "$1" | sed '/^$/d' | crontab -
}

install() {
  local tool
  for tool in git docker flock crontab tar; do command -v "$tool" > /dev/null || { echo "This needs $tool."; exit 1; }; done
  git fetch -q origin main || { echo "Couldn't fetch from GitHub without a password, which cron would need."; exit 1; }
  # minutes 2, 7, 12…: clear of the hour, when other jobs start
  schedule "2-59/5 * * * * PATH=\"$PATH\" \"$HERE/deploy.sh\" > /dev/null 2>&1" \
    && echo "It'll check for updates every 5 minutes. See how it's doing with ./deploy.sh status"
}

status() {
  echo "Running: $(name HEAD)"
  echo "Container: $(docker compose ps --format '{{.Status}}' "$SERVICE")"
  if [ -e "$STATE/paused" ]; then echo "Updates: paused"
  elif crontab -l 2>/dev/null | grep -qF "$HERE/deploy.sh"; then echo "Updates: every 5 minutes"
  else echo "Updates: off (./deploy.sh install)"; fi
  [ ! -s "$STATE/skip" ] || [ "$(cat "$STATE/skip")" != "$(git rev-parse origin/main)" ] || echo "Not using: $(name origin/main)"
  if [ -s "$STATE/log" ]; then echo; tail -n 12 "$STATE/log"; fi
}

main "$@"; exit
