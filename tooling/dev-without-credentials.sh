#!/usr/bin/env bash
# Starts `alchemy dev` with no access to Cloudflare credentials.
# The script removes the credential variables and points HOME at an empty
# directory, so Alchemy cannot read a wrangler login or an Alchemy profile.
# It also removes ALCHEMY_HOME, which can point Alchemy at another profile folder.
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

empty_home="$(mktemp -d)"
trap 'rm -rf "$empty_home"' EXIT

# Resolve the real Node binary directory before clearing HOME so version-manager
# shims (mise, asdf, nvm) do not fail when HOME points at the empty directory.
node_bin_dir="$(dirname "$(node -e 'console.log(process.execPath)')")"

# The API accepts a passkey only from the origin of the web Worker, port included.
webauthn_origin="${WEBAUTHN_ORIGIN:-$(sed -n 's/^WEBAUTHN_ORIGIN=//p' .env.schema)}"

# No `exec`: the shell must stay alive so that the EXIT trap removes the directory.
env \
  -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID -u CLOUDFLARE_API_KEY -u CLOUDFLARE_EMAIL \
  -u CLOUDFLARE_ACCOUNT_EMAIL -u ALCHEMY_HOME -u ALCHEMY_PROFILE \
  HOME="$empty_home" PATH="$node_bin_dir:$PATH" WEBAUTHN_ORIGIN="$webauthn_origin" \
  ./node_modules/.bin/alchemy dev --no-input "$@"
