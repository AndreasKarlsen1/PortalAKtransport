# Portalen for Railway: innlogging foran DDD-analysen.
FROM node:24-alpine
ENV PORT=8080
WORKDIR /app/server
COPY kilde/js/ddd.js kilde/js/mapper.js kilde/js/demo.js ../kilde/js/
COPY server/server.js server/pris.js server/rute.js server/bom.js server/timelister.js server/dddmapper.js server/kostnad.js server/avregning.js server/avregningopp.js server/drivstoff.js server/drivstoffopp.js server/epost.js server/test.js ./
COPY DDD-analyse.html ./program.html
# Feiler testene, stopper byggingen, og forrige versjon blir liggende ute.
RUN node --test test.js && rm test.js ../kilde/js/demo.js
CMD ["node", "server.js"]
