#!/bin/bash
# Finish an archive update after the running app exits.
set -u

ROOT="$1"
PID="$2"
SOURCE="$3"
REVISION="$4"
STAGE="${SOURCE%/*}"
APP="$ROOT/myFile.app"
BACKUP="$STAGE/previous-myFile.app"
LOG="$ROOT/.runtime/update.log"
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin"

while kill -0 "$PID" 2>/dev/null; do sleep 0.5; done

swap_app() {
  # Build alongside the old app on the same volume. Rename only after signing.
  if grep -q 'MYFILE_INSTALL_ROOT' "$SOURCE/scripts/env.sh"; then
    MYFILE_INSTALL_ROOT="$ROOT" MYFILE_ARCHIVE_REVISION="$REVISION" /bin/bash "$SOURCE/install.sh" --no-open || return 1
  else
    # Older installers keep their toolchain inside the extracted source.
    # The built app still finds the existing data after moving beside .myfile-root.
    MYFILE_ARCHIVE_REVISION="$REVISION" /bin/bash "$SOURCE/install.sh" --no-open || return 1
  fi
  [ -x "$SOURCE/myFile.app/Contents/MacOS/myFile" ] || return 1
  mv "$APP" "$BACKUP" || return 1
  mv "$SOURCE/myFile.app" "$APP" || return 1
  open "$APP" || return 1
}

if swap_app >"$LOG" 2>&1; then
  rm -rf "$STAGE"
  exit 0
fi

if [ -d "$BACKUP" ]; then
  # If restoring fails, keep the backup in the staging folder for recovery.
  if [ -e "$APP" ]; then mv "$APP" "$STAGE/failed-myFile.app" >>"$LOG" 2>&1; fi
  if [ ! -e "$APP" ]; then mv "$BACKUP" "$APP" >>"$LOG" 2>&1; fi
fi
if [ -d "$BACKUP" ]; then
  printf 'The previous app is at %s\n' "$BACKUP" >>"$LOG"
else
  rm -rf "$STAGE"
fi
osascript -e 'display dialog "myFile could not finish updating. Details are in .runtime/update.log inside the myFile folder." buttons {"OK"} with icon caution' >/dev/null 2>&1
[ -d "$APP" ] && open "$APP"
exit 1
