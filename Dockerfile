FROM node:22-bookworm-slim

# The apply browser (Chromium) and its TLS trust need these; the slim image has neither.
# curl fetches the Blood Browser binary below.
# xvfb/x11vnc/novnc/websockify let a student watch and finish a form the bot filled.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates chromium curl xvfb x11vnc novnc websockify \
  && rm -rf /var/lib/apt/lists/*

# Blood Browser handles the cheap reads (see BLOOD_BROWSER_*); Chromium keeps the form fills.
RUN curl -fsSL https://raw.githubusercontent.com/context-dot-dev/blood-browser/main/install.sh \
  | PREFIX=/usr/local sh -s install

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN node scripts/patch-baileys.mjs --strict
RUN node scripts/fetch-tessdata.mjs && npm run build && npm prune --omit=dev
ENV TESSDATA_DIR=/app/tessdata
ENV TINYBROWSER_ENGINE=chromium
ENV CHROMIUM_BIN=/usr/bin/chromium
ENV BLOOD_BROWSER_BIN=/usr/local/bin/blood-browser
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium

ENV NODE_ENV=production
EXPOSE 10000

CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
