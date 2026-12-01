FROM node:24-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY index.js ./
ENV NODE_ENV=production PORT=4300 IMDS_PORT=4301 DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 4300 4301
CMD ["node", "index.js"]
