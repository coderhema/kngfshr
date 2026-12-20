FROM node:22-bookworm-slim

# tinybrowser (the apply browser) reads the system CA store; the slim image has none.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN node scripts/patch-baileys.mjs --strict
RUN node scripts/fetch-tessdata.mjs && npm run build && npm prune --omit=dev
ENV TESSDATA_DIR=/app/tessdata

ENV NODE_ENV=production
EXPOSE 10000

CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
