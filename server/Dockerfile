# Optional self-hosted relay (Cloudflare is the recommended deployment).
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src ./src
EXPOSE 8080
# Provide IAR_KEY, ADMIN_KEY, PUBLIC_URL as environment variables; mount a volume at /app/data
ENV DATA_DIR=/app/data
CMD ["node", "src/index.js"]
