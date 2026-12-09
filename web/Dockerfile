# Static site: the build happens before (npm run build); this image only serves dist/.
FROM nginx:1.27-alpine
COPY nginx-headers.conf /etc/nginx/snippets/fornacia-headers.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY dist /usr/share/nginx/html
