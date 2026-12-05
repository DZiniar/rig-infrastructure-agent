FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY server.js ./

ENV NODE_ENV=production
USER node
EXPOSE 8083
CMD ["node", "server.js"]
