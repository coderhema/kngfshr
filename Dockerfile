FROM node:22-bookworm-slim

# The apply browser (Lightpanda) and its TLS trust need these; the slim image has neither.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl jq \
  && rm -rf /var/lib/apt/lists/*
# Lightpanda speaks CDP with real V8 and is far lighter than Chromium.
RUN curl -fsSL https://pkg.lightpanda.io/install.sh | bash -s 1.0.10
ENV PATH="/root/.local/bin:${PATH}"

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
