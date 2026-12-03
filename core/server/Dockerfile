FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY server.js admin.js land.js around.js trigger.js altland.js sample.js mail.js geoip.js geopref.js geodecide.js geoauto.js geoupdate.mjs admin.html ./
COPY shop ./shop
ENV NODE_ENV=production TZ=Asia/Tokyo
USER node
EXPOSE 3000
CMD ["node", "server.js"]
