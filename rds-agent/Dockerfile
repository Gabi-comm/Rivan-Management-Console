FROM node:24-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY index.js ./
ENV NODE_ENV=production PORT=4100 DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 4100
CMD ["node", "index.js"]
