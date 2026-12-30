# Build app
FROM node:26-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
# Values come from the Komodo build args (scorebuddies-frontend)
ARG REACT_APP_ADSENSE_CLIENT
ARG REACT_APP_ADSENSE_SLOT
RUN npm run build

# Serve with Nginx
FROM nginx:alpine
COPY --from=builder /app/build /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
