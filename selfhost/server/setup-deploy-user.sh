#!/bin/sh
# Lets GitHub Actions publish the site, and nothing else. Run as root on the server, from the
# folder that has update-site.sh and deploy-site-stdin.sh:
#   ./setup-deploy-user.sh <file with the deploy public key>
#
# - user l2deploy: no password, owns the site folder only (no access to the database, Docker or .env);
# - its SSH key can run only /usr/local/bin/l2aes-deploy-site (forced command, no shell, no
#   forwarding): the site arrives as .tar.gz on stdin and goes live through update-site.sh.
# Safe to run again, e.g. to replace the key.
set -eu

KEY_FILE="${1:?usage: setup-deploy-user.sh <public key file>}"
HERE=$(cd "$(dirname "$0")" && pwd)
SITE_DIR="${SITE_DIR:-/opt/l2aes/supabase/selfhost/site}"

KEY=$(head -n 1 "$KEY_FILE")
case "$KEY" in
  ssh-ed25519\ *|ssh-rsa\ *|ecdsa-sha2-*) ;;
  *) echo "$KEY_FILE does not look like an SSH public key" >&2; exit 1 ;;
esac

if ! id l2deploy >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /home/l2deploy --shell /bin/sh l2deploy
fi
# "*": no password can ever log in, yet the account is not "locked" (sshd would refuse the key too)
usermod -p '*' l2deploy

install -m 755 -o root -g root "$HERE/deploy-site-stdin.sh" /usr/local/bin/l2aes-deploy-site
mkdir -p "$SITE_DIR"
chown -R l2deploy:l2deploy "$SITE_DIR"

# The key file belongs to root, so l2deploy cannot change what its key may do
install -d -m 755 -o root -g root /home/l2deploy/.ssh
printf 'restrict,command="/usr/local/bin/l2aes-deploy-site" %s\n' "$KEY" > /home/l2deploy/.ssh/authorized_keys
chmod 644 /home/l2deploy/.ssh/authorized_keys

echo "l2deploy ready: its key can only publish the site in $SITE_DIR"
