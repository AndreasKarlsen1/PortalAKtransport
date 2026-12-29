# Webserver for Railway. Bare selve programmet legges ut, ikke kildekode eller tester.
FROM caddy:2-alpine
ENV PORT=8080
COPY Caddyfile /etc/caddy/Caddyfile
COPY DDD-analyse.html /srv/index.html
