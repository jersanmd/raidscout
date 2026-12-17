#!/bin/sh
# The only command the GitHub Actions deploy key can run: setup-deploy-user.sh installs this file
# as /usr/local/bin/l2aes-deploy-site and forces it for that key in ~l2deploy/.ssh/authorized_keys,
# whatever command the client asks for. Reads the built site as .tar.gz on stdin (at most 100 MB)
# and publishes it with update-site.sh.
set -eu
umask 022

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

head -c 104857600 > "$TMP/site.tgz"
/opt/l2aes/supabase/selfhost/update-site.sh "$TMP/site.tgz"
