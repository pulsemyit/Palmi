#!/bin/sh
# Reconstruit la console d'un commit PUBLIÉ, avec les cartes de source du navigateur, pour le relevé des composants
# (tools/release/releve-sbom.mjs, ADR 0048). Rien de ce qui sort d'ici n'est livré : l'image du registre reste la
# référence, et releve-sbom.mjs refuse le relevé si un seul de ses fichiers `_nuxt` diffère de ceux-ci.
#
# Usage : sh tools/release/reconstruire-console.sh <sources du commit>
#
# `sourcemap.client=hidden` : cartes écrites à côté des fichiers, sans le commentaire qui changerait leur contenu.
# Réglage posé dans la copie jetable des sources, jamais dans le produit.
set -eu
[ $# -eq 1 ] && [ -f "$1/apps/console/package.json" ] || { echo "usage : reconstruire-console.sh <sources>" >&2; exit 2; }
cd "$1"
pnpm install --frozen-lockfile --ignore-scripts
pnpm rebuild esbuild vue-demi
printf 'sourcemap.client=hidden\n' >> apps/console/.nuxtrc
NUXT_TELEMETRY_DISABLED=1 CI=1 NODE_OPTIONS=--max-old-space-size=2560 pnpm --filter @rmm/console exec nuxt build
