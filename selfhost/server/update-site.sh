#!/bin/sh
# Puts a new build of the site in place: update-site.sh /tmp/site.tgz
# (site.tgz = the contents of dist/, packed with: tar -czf site.tgz -C dist .)
#
# The files are synced into the existing site folder rather than swapping the folder:
# Caddy has that folder mounted, and a swapped one stays invisible to it until a restart.
# --delay-updates puts every new file in place at the end, so visitors don't load a half-copied build.
#
# The site folder belongs to the user l2deploy (setup-deploy-user.sh), which GitHub Actions deploys
# as; run by root, the script switches to that user so the files keep one owner.
set -eu

ARCHIVE="${1:?usage: update-site.sh <site.tgz>}"
SITE_DIR="${SITE_DIR:-/opt/l2aes/supabase/selfhost/site}"
case "$ARCHIVE" in /*) ;; *) ARCHIVE="$PWD/$ARCHIVE" ;; esac
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd /  # l2deploy may not enter the caller's folder (e.g. /root)

if [ "$(id -u)" = 0 ] && id l2deploy >/dev/null 2>&1; then
  exec runuser -u l2deploy -- "$SELF" "$ARCHIVE"
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

tar --no-same-owner -xzf "$ARCHIVE" -C "$TMP"
[ -f "$TMP/index.html" ] || { echo "no index.html in $ARCHIVE" >&2; exit 1; }
# Only plain files and folders: a link could make Caddy serve files from outside the site
if [ -n "$(find "$TMP" ! -type f ! -type d | head -n 1)" ]; then
  echo "links or special files in $ARCHIVE, not published" >&2
  exit 1
fi
chmod -R a+rX "$TMP"
mkdir -p "$SITE_DIR"
rsync -a --delete-delay --delay-updates "$TMP/" "$SITE_DIR/"
echo "site updated: $(find "$SITE_DIR" -type f | wc -l) files, $(du -sh "$SITE_DIR" | cut -f1)"
