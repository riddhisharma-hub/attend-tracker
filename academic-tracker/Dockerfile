FROM node:24-alpine

WORKDIR /app

COPY package.json server.js admin-portal.html admin-portal.js ./
COPY public ./public

RUN mkdir -p /data/pdfs && chown -R node:node /app /data

USER node

ENV PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    TRUST_PROXY=true \
    FORCE_SECURE_COOKIES=true

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
