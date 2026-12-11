# 多阶段构建：Node 构建 React+TS+Vite 静态产物，Python 运行时托管 dist
# 并保留题给的 B 版字形 +300ms 延时（serve.py）。
FROM node:22-alpine AS build
WORKDIR /app

# 镜像构建只需要前端依赖；Playwright 仅用于宿主侧核验脚本，
# 跳过其浏览器二进制下载以缩小构建上下文与镜像。
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# 优先利用锁文件安装可复现依赖；网络受限时回退到 npmmirror 解析
COPY package.json package-lock.json ./
RUN npm ci --registry=https://registry.npmmirror.com --no-audit --no-fund \
    || npm install --registry=https://registry.npmmirror.com --no-audit --no-fund

COPY tsconfig.json tsconfig.node.json vite.config.ts index.html ./
COPY src ./src
COPY public ./public
RUN npm run build

FROM python:3.12-slim AS runtime
WORKDIR /app
COPY serve.py ./serve.py
COPY --from=build /app/dist ./dist

# 容器内监听所有网卡；端口与 docker-compose 映射一致
EXPOSE 8765
CMD ["python3", "serve.py", "--host", "0.0.0.0", "--port", "8765"]
