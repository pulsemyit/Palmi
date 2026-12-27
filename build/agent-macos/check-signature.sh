#!/bin/sh
# Garde du tag `v*` (agent-macos.yml, issue #75, ADR 0017) : les fichiers à publier sont signés par le
# certificat interne, sinon le run échoue avant tout artefact et toute release. Lit le manifeste écrit par
# finalize.sh après verify.sh : `signing: "internal"`, `signed: true`, empreinte du certificat versionné, et
# `signed: true` pour le binaire universel et son archive (les binaires fins, jamais publiés, ne sont pas signés).
# Pendant macOS de `build/agent-windows/check-dist.sh signe`. À la demande et la nuit : non appelé.
#
# Usage : check-signature.sh <dist>
set -eu

dist=${1:-}
fail() { echo "check-signature : $*" >&2; exit 1; }
[ -n "$dist" ] || fail "usage : check-signature.sh <dist>"

manifest="$dist/manifest.json"
[ -f "$manifest" ] || fail "$manifest absent"
pin="$(dirname "$0")/signing-cert.sha1"
expected=$(tr -d '[:space:]' < "$pin")
[ -n "$expected" ] || fail "$pin vide"

grep -q '^  "signing": "internal",$' "$manifest" \
  || fail "agent macOS non signé par le certificat interne ($(grep '"signing"' "$manifest" | tr -d ' ,')) : rien ne sera publié. Secrets RMM_MACOS_SIGNING_P12 et RMM_MACOS_SIGNING_P12_PASSWORD remis à ce run ?"
grep -q '^  "signed": true,$' "$manifest" || fail "manifeste signed: false"
grep -qF "  \"signing_certificate_sha1\": \"$expected\"," "$manifest" \
  || fail "certificat différent de celui de $pin"
for path in 'bin/universal-apple-darwin/rmm-agent' 'archives/rmm-agent-macos-[^"/]*[.]tar[.]gz'; do
  grep "\"path\": \"$path\"" "$manifest" | grep -q '"signed": true' \
    || fail "$path non signé ou absent du manifeste"
done
echo "agent macOS signé par le certificat interne $expected (manifeste vérifié)"
