# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
#
# Caddy avec le module layer4 (github.com/mholt/caddy-l4) : il aiguille agents.<domaine> en passage TCP
# (sans terminaison TLS) vers rmm-server, ce que le Caddy standard ne sait pas faire. Le binaire est
# compilé en croisé par Go sur la plateforme de l'hôte : linux/amd64 et linux/arm64 sans émulation.
#
# Contexte de construction : deploy/compose (docker-compose.yml le construit lui-même).
#
#   docker buildx build -f deploy/compose/caddy/Dockerfile deploy/compose                  # image (runtime)
#   docker buildx build -f deploy/compose/caddy/Dockerfile --target check deploy/compose    # vérifications
#
# La cible `check` valide le Caddyfile (`caddy validate`, réglages de production puis locaux), essaie
# son comportement sur 127.0.0.1 (test-proxy.sh), et vérifie docker-compose.yml et sa surcharge locale
# (`docker compose config`, sans démon Docker), et essaie les rôles PostgreSQL (postgres/test-roles.sh).

# Versions de Caddy (2.11.9) et de caddy-l4 (v0.1.3), et de toutes leurs dépendances : caddy/build/go.mod
# et go.sum, versionnés (issue #40 ; remplace `xcaddy build`, qui résolvait les dépendances à chaque
# construction sans go.sum). `-mod=readonly` : un go.sum incomplet ou altéré fait échouer, rien n'est
# résolu à la volée. GOTOOLCHAIN=auto : si l'image a un Go plus ancien que la directive `go` de go.mod,
# Go télécharge EXACTEMENT cette version, vérifiée par la base de sommes de contrôle de Go (port 443).
# Mise à jour (Go et réseau sur un job `seve run`, jamais en local) : dans caddy/build,
#   go get github.com/caddyserver/caddy/v2@v<version> github.com/mholt/caddy-l4@v<version> && go mod tidy
# puis rapatrier go.mod et go.sum, et monter les images `caddy:<version>-builder` et `caddy:<version>`
# ci-dessous (empreintes) à la même version de Caddy, ainsi que CADDY_VERSION (étape `runtime`).
FROM --platform=$BUILDPLATFORM caddy:2.11.9-builder@sha256:409a9e515de42fb07fda78ac23b0c37f75d6a039858c399cad3de5c1c97eeeeb AS outils

FROM outils AS builder
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
COPY caddy/build/ ./
RUN GOOS=${TARGETOS} GOARCH=${TARGETARCH} CGO_ENABLED=0 GOTOOLCHAIN=auto GOFLAGS=-mod=readonly \
    go build -trimpath -ldflags '-s -w' -o /out/caddy . \
 && ls -l /out/caddy

FROM caddy:2.11.9@sha256:ba5419d52b77fc3e52d78418342ed27f009d9d36dbae790d12a5dfbbde1b4ab7 AS base

# Paquets Alpine de l'image officielle, mis à jour. L'amont ne reconstruit pas `caddy:<version>` quand
# Alpine corrige un paquet : son étiquette, donc l'empreinte ci-dessus, garde les anciens (busybox, OpenSSL,
# zlib) jusqu'à la version suivante. Monter l'empreinte n'y suffit pas.
#   - Sur la plateforme de l'hôte, sans émulation : `apk --root --arch` écrit les fichiers de la cible dans
#     /racine, `--no-scripts` n'exécute aucun de ses programmes. Ces paquets n'en ont pas besoin : les liens
#     de busybox et le magasin de certificats sont ceux de l'image de base.
#   - Révisions MINIMALES, pas exactes : Alpine retire une révision de ses dépôts dès la suivante ; un
#     épinglage exact ferait échouer `docker compose build` et `install.sh --construire` peu après chaque
#     version. Les dépôts sont signés, vérifiés par les clés de l'image de base. Sous le minimum (miroir en
#     retard), la construction échoue.
#   - Nouveau correctif Alpine : relever le minimum ci-dessous. C'est aussi ce qui fait rejouer cette étape,
#     que le cache de construction garderait sinon telle quelle.
FROM outils AS paquets
ARG TARGETARCH
ARG PAQUETS_MINIMUM="busybox=1.37.0-r35 busybox-binsh=1.37.0-r35 ssl_client=1.37.0-r35 libcrypto3=3.5.10-r0 libssl3=3.5.10-r0 zlib=1.4-r0"
COPY --from=base / /racine/
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) arch=x86_64 ;; \
      arm64) arch=aarch64 ;; \
      *) echo "architecture non prise en charge : ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    rm /racine/usr/bin/caddy; \
    apk --root /racine --arch "$arch" --no-cache --no-scripts upgrade; \
    apk --root /racine --arch "$arch" list --installed | sort; \
    for minimum in ${PAQUETS_MINIMUM}; do \
      nom=${minimum%%=*}; \
      version=$(awk -v nom="$nom" '/^P:/ { p = substr($0, 3) } /^V:/ && p == nom { print substr($0, 3) }' \
        /racine/lib/apk/db/installed); \
      case "$(apk version --test "${version:-0}" "${minimum#*=}")" in \
        '='|'>') ;; \
        *) echo "$nom : ${version:-absent}, ${minimum#*=} attendu au moins" >&2; exit 1 ;; \
      esac; \
    done

# Racine recopiée d'un bloc plutôt que par-dessus l'image officielle : les fichiers des anciens paquets
# n'y restent pas. La configuration de l'image officielle est donc reprise ici à l'identique.
FROM scratch AS runtime
COPY --from=paquets /racine/ /
COPY --from=builder /out/caddy /usr/bin/caddy
COPY caddy/Caddyfile /etc/caddy/Caddyfile
COPY caddy/profils/ /etc/caddy/profils/
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    CADDY_VERSION=v2.11.9 \
    XDG_CONFIG_HOME=/config \
    XDG_DATA_HOME=/data
LABEL org.opencontainers.image.version="${CADDY_VERSION}" \
      org.opencontainers.image.url="https://caddyserver.com" \
      org.opencontainers.image.documentation="https://caddyserver.com/docs" \
      org.opencontainers.image.vendor="Light Code Labs" \
      org.opencontainers.image.licenses="Apache-2.0"
EXPOSE 80 443 443/udp 2019
WORKDIR /srv
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]

# --- Vérifications (cible `check`, construite par .seve/workflows/images.yml) -----------------------

# Le Caddyfile se charge et ses modules se provisionnent (layer4 compris), avec les réglages de
# production puis ceux du mode local. L'image elle-même sert : construire `check` pour la plateforme de
# l'hôte (linux/amd64 sur les runners), sans quoi ce RUN demanderait une émulation.
FROM runtime AS check-caddy
# Racine mise à jour hors de l'image : ses programmes tournent, ses liens et dossiers tiennent toujours, et
# les fichiers des paquets sont ceux de la base (`apk audit` ne sort que les écarts), certificats compris.
# Écarts `x` (attributs étendus seuls) écartés : sur un hôte SELinux (runner Fedora), le noyau étiquette
# chaque fichier (`security.selinux`), image officielle comprise. Contenu modifié (`U`) et fichier supprimé
# (`X`) restent signalés, étiquette ou non. L'attribut qui donne des droits, `security.capability`, serait
# caché lui aussi : `getcap` le cherche à part, et aucun programme de l'image ne doit en porter.
RUN set -eu; \
    apk audit --system > /tmp/audit; \
    sed '/^x /d' /tmp/audit > /tmp/ecarts; \
    if [ -s /tmp/ecarts ]; then echo "fichiers différents de leur paquet :" >&2; cat /tmp/ecarts >&2; exit 1; fi; \
    getcap -r /bin /lib /sbin /usr > /tmp/capacites; \
    if [ -s /tmp/capacites ]; then echo "capacités inattendues :" >&2; cat /tmp/capacites >&2; exit 1; fi; \
    for lien in $(busybox --list-full); do \
      [ -e "/$lien" ] || { echo "commande busybox sans lien : /$lien" >&2; exit 1; }; \
    done; \
    [ "$(stat -c %a /config/caddy /data/caddy | sort -u)" = 1777 ]; \
    [ -s /etc/ssl/certs/ca-certificates.crt ]; \
    [ "$(caddy version | cut -d ' ' -f 1)" = "$CADDY_VERSION" ]; \
    caddy list-modules | grep -E '^layer4\.handlers\.proxy$'
# Chaque reverse_proxy (/mcp et /api/v1 vers rmm-server:8080, le reste vers console:3000) a un keepalive
# amont explicite (trois `idle_timeout` dans la configuration adaptée), sous le délai d'inactivité de l'amont : valeurs
# vérifiées par apps/console/tests/unit/caddyfile-keepalive.spec.ts, à chaque `seve test`.
RUN set -eu; \
    RMM_CONSOLE_HOST=console.example.com RMM_AGENTS_HOST=agents.example.com \
    RMM_PROXY_ALLOWED_IPS="203.0.113.0/24 2001:db8::/32" \
      caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; \
    RMM_CONSOLE_HOST=console.rmm.localhost RMM_AGENTS_HOST=agents.rmm.localhost \
    RMM_PROXY_ALLOWED_IPS="0.0.0.0/0 ::/0" \
      caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; \
    RMM_CONSOLE_HOST=console.example.com RMM_AGENTS_HOST=agents.example.com \
    RMM_PROXY_ALLOWED_IPS="0.0.0.0/0 ::/0" \
      caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile --pretty > /tmp/caddy.json; \
    grep -q '"layer4"' /tmp/caddy.json; \
    grep -q 'tcp/rmm-server:8443' /tmp/caddy.json; \
    grep -q '"proxy_protocol": "v2"' /tmp/caddy.json; \
    [ "$(grep -c '"idle_timeout"' /tmp/caddy.json)" = 3 ] \
      || { echo "keepalive amont absent d'un reverse_proxy" >&2; exit 1; }; \
    echo ok > /caddy-ok
# Comportement réel du Caddyfile sur 127.0.0.1 (passage TCP des agents, routes, X-Forwarded-For, liste
# d'IP) : voir test-proxy.sh. openssl et curl ne servent qu'à cet essai (pas dans l'image publiée).
RUN apk add --no-cache openssl curl
COPY caddy/test-proxy.sh /usr/local/bin/test-proxy.sh
RUN sh /usr/local/bin/test-proxy.sh

# docker-compose.yml (et la surcharge locale) avec .env.example : syntaxe, interpolation, références.
FROM --platform=$BUILDPLATFORM docker:29.10.2-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439 AS check-compose
WORKDIR /repo/deploy/compose
COPY . ./
# Contextes de construction référencés par docker-compose.yml (vides ici : seule la syntaxe compte).
RUN mkdir -p /repo/build/server /repo/build/console \
 && touch /repo/build/server/Dockerfile /repo/build/console/Dockerfile
# Secrets vides des modèles remplacés par des valeurs factices (les `${…:?}` refusent une valeur vide).
RUN set -eu; \
    docker compose version; \
    fill() { sed -E 's/^(POSTGRES_SUPERUSER_PASSWORD|RMM_DB_PASSWORD|RMM_DB_SERVER_PASSWORD|RMM_DB_CONSOLE_DATA_PASSWORD|BETTER_AUTH_SECRET|RMM_SEED_PASSWORD)=$/\1=valeur-factice-de-verification-0000000000000000/' "$1" > .env; }; \
    fill .env.example; \
    docker compose -f docker-compose.yml config --quiet; \
    docker compose -f docker-compose.yml config --services | sort | tee /tmp/services; \
    for service in caddy console console-migrate db db-roles rmm-server; do \
      grep -qx "$service" /tmp/services || { echo "service manquant : $service" >&2; exit 1; }; \
    done; \
    docker compose -f docker-compose.yml --profile admin config --services | grep -qx console-admin; \
    docker compose -f docker-compose.yml --profile admin config | grep -q 'target: /amorcage$'; \
    if docker compose -f docker-compose.yml --profile admin config | grep -A3 'target: /amorcage$' \
      | grep -q 'create_host_path: true'; then \
      echo "console-admin : ./amorcage serait créé à root par Docker s'il manque" >&2; exit 1; \
    fi; \
    docker compose -f docker-compose.yml config | grep -q 'RMM_TRUSTED_PROXIES: 172.30.0.10/32,fd72:6d6d:0:0::10/128$'; \
    docker compose -f docker-compose.yml config | grep -q 'enable_ipv6: true' \
      && docker compose -f docker-compose.yml config | grep -q 'subnet: fd72:6d6d:0:0::/64$' \
      && docker compose -f docker-compose.yml config | grep -q 'ipv6_address: fd72:6d6d:0:0::10$' \
      || { echo "réseau rmm : double pile attendue, adresse IPv6 fixe de Caddy (issue #9)" >&2; exit 1; }; \
    RMM_NETWORK_PREFIX_V6=fd12:3456:789a:1 docker compose -f docker-compose.yml config \
      | grep -q 'RMM_TRUSTED_PROXIES: 172.30.0.10/32,fd12:3456:789a:1::10/128$'; \
    RMM_HTTP_PORT=0.0.0.0:80 RMM_HTTPS_PORT=0.0.0.0:443 docker compose -f docker-compose.yml config \
      | grep -c 'host_ip: 0.0.0.0$' | grep -qx 2 \
      || { echo "repli IPv4 seul (RMM_HTTP_PORT=0.0.0.0:80) : publication sur 0.0.0.0 attendue" >&2; exit 1; }; \
    docker compose -f docker-compose.yml -f docker-compose.ipv4.yml config > /tmp/ipv4.yml; \
    if grep -nE 'enable_ipv6: true|ipv6_address|subnet: fd' /tmp/ipv4.yml >&2; then \
      echo "repli réseau IPv4 seul (docker-compose.ipv4.yml) : il reste de l'IPv6 (lignes ci-dessus)" >&2; exit 1; \
    fi; \
    grep -c 'host_ip: 0.0.0.0$' /tmp/ipv4.yml | grep -qx 2 \
      && grep -q 'subnet: 172.30.0.0/24$' /tmp/ipv4.yml \
      && grep -q 'ipv4_address: 172.30.0.10$' /tmp/ipv4.yml \
      || { echo "repli réseau IPv4 seul : publication 0.0.0.0 et réseau IPv4 attendus" >&2; exit 1; }; \
    COMPOSE_FILE=docker-compose.yml:docker-compose.ipv4.yml docker compose config | grep -c 'host_ip: 0.0.0.0$' | grep -qx 2; \
    docker compose -f docker-compose.yml config | grep -q 'DATABASE_URL: postgres://rmm_server:' \
      || { echo "rmm-server doit se connecter avec le rôle rmm_server (issue #22)" >&2; exit 1; }; \
    if docker compose -f docker-compose.yml config | grep -q 'published: "8443"'; then \
      echo "la production ne doit publier que 80 et 443" >&2; exit 1; \
    fi; \
    docker compose -f docker-compose.yml config | grep -q 'RMM_PACKAGES_DIR: /var/lib/rmm-packages$'; \
    docker compose -f docker-compose.yml config | grep -A2 'source: packages-data$' \
      | grep -q 'target: /var/lib/rmm-packages$' \
      || { echo "dépôt de paquets : volume packages-data absent de RMM_PACKAGES_DIR" >&2; exit 1; }; \
    docker compose -f docker-compose.yml config | grep -A2 'source: server-data$' \
      | grep -q 'target: /var/lib/rmm-server$'; \
    docker compose -f docker-compose.yml config | grep -q 'RMM_CONSOLE_JWKS_URL: http://console:3000/api/auth/jwks'; \
    docker compose -f docker-compose.yml config | grep -q 'RMM_JWT_ISSUER: https://console.example.com$'; \
    docker compose -f docker-compose.yml config | grep -q 'RMM_AGENT_PUBLIC_URL: wss://agents.example.com/agent'; \
    docker compose -f docker-compose.yml config | grep -q 'RMM_CONSOLE_HOST: console.example.com$'; \
    docker compose -f docker-compose.yml config | grep -q 'RMM_AGENTS_HOST: agents.example.com$'; \
    docker compose -f docker-compose.yml config | grep -q 'RMM_AGENT_TLS_HOSTNAMES: agents.example.com$'; \
    RMM_CONSOLE_HOST=rmm.example.org RMM_AGENTS_HOST=rmm-agents.example.org docker compose -f docker-compose.yml config > /tmp/noms.yml; \
    for line in 'RMM_CONSOLE_HOST: rmm.example.org' 'RMM_AGENTS_HOST: rmm-agents.example.org' \
      'BETTER_AUTH_URL: https://rmm.example.org' 'RMM_JWT_ISSUER: https://rmm.example.org' \
      'RMM_AGENT_PUBLIC_URL: wss://rmm-agents.example.org/agent' 'RMM_AGENT_TLS_HOSTNAMES: rmm-agents.example.org'; do \
      grep -q "$line\$" /tmp/noms.yml || { echo "noms d'hôte libres (#209) : « $line » attendu" >&2; exit 1; }; \
    done; \
    if grep -nE '(console|agents)\.example\.com' /tmp/noms.yml >&2; then \
      echo "noms d'hôte libres (#209) : un nom par défaut reste (lignes ci-dessus)" >&2; exit 1; \
    fi; \
    docker compose -f docker-compose.yml config | grep -q 'RMM_CONSOLE_ALLOWED_CIDRS: ""'; \
    for valeur in '' cspn; do \
      RMM_PROFILE="$valeur" docker compose -f docker-compose.yml --profile admin config > /tmp/profil.yml; \
      [ "$(grep -c "RMM_PROFILE: ${valeur:-\"\"}\$" /tmp/profil.yml)" = "$([ -n "$valeur" ] && echo 4 || echo 3)" ] \
        && grep -q "RMM_PROFILE: ${valeur:-aucun}\$" /tmp/profil.yml \
        || { echo "RMM_PROFILE=« $valeur » : attendue de rmm-server, console, console-admin et caddy (ADR 0049)" >&2; exit 1; }; \
    done; \
    RMM_CONSOLE_ALLOWED_CIDRS="203.0.113.0/24 2001:db8::/32" docker compose -f docker-compose.yml config \
      | grep -q 'RMM_CONSOLE_ALLOWED_CIDRS: 203.0.113.0/24 2001:db8::/32 172.30.0.30/32 fd72:6d6d:0:0::30/128$'; \
    RMM_CONSOLE_ALLOWED_CIDRS="203.0.113.0/24 2001:db8::/32" docker compose -f docker-compose.yml config \
      | grep -q 'RMM_PROXY_ALLOWED_IPS: 203.0.113.0/24 2001:db8::/32$'; \
    fill .env.local.example; \
    docker compose -f docker-compose.yml -f docker-compose.local.yml --profile seed config --quiet; \
    docker compose -f docker-compose.yml -f docker-compose.local.yml --profile seed config --services | grep -qx console-seed; \
    rm .env; \
    echo ok > /compose-ok

# Rôles PostgreSQL (issue #22) sur un vrai serveur, celui de l'image du compose : test-roles.sh.
FROM postgres:17.12-trixie@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57 AS check-roles
COPY postgres/ /roles/
RUN sh /roles/test-roles.sh && echo ok > /roles-ok

FROM scratch AS check
COPY --from=check-caddy /caddy-ok /
COPY --from=check-compose /compose-ok /
COPY --from=check-roles /roles-ok /

# Image par défaut (dernière étape) : Caddy avec layer4.
FROM runtime
# Commit de construction (issue #75), comme rmm-server et rmm-console ; « unknown » pour une image construite
# à la main par docker compose. Les labels non cités (version, licence, éditeur) sont ceux de l'image Caddy,
# repris dans l'étape `runtime`.
ARG GIT_COMMIT=unknown
LABEL org.opencontainers.image.title="rmm-caddy" \
      org.opencontainers.image.description="Caddy avec le module layer4, entrée de l'installation docker compose" \
      org.opencontainers.image.source="https://github.com/pulsemyit/Palmi" \
      org.opencontainers.image.revision="${GIT_COMMIT}"
