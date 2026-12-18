FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data SITE_DIR=/site HTTP_PORT=8080 SMTP_PORT=2525 TRUST_PROXY=1 BIND_ADDRESS=0.0.0.0 SMTP_BIND=0.0.0.0
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
RUN mkdir -p /data
EXPOSE 8080 2525
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.js"]
