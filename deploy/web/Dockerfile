# Sarvaikam as a static site for ai.sarvaikam.com (Oracle core, behind Traefik + cert-manager).
# Built by .github/workflows/pages.yml from the same tested, cache-stamped webapp/ as GitHub Pages.
# Runs as non-root on port 8080; the root filesystem can be read-only (only /tmp is written).
FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY deploy/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --chown=101:101 webapp/ /usr/share/nginx/html/
EXPOSE 8080
