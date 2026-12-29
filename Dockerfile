# Portalen for Railway: innlogging foran DDD-analysen.
FROM node:24-alpine
ENV PORT=8080
WORKDIR /app
COPY server/server.js server/pris.js server/rute.js server/bom.js server/timelister.js server/test.js ./
COPY DDD-analyse.html ./program.html
# Feiler testene, stopper byggingen, og forrige versjon blir liggende ute.
RUN node --test test.js && rm test.js
CMD ["node", "server.js"]
