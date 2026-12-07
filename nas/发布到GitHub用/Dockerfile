# 涂鸦zcode · NAS 工具站镜像
#
# 镜像商店那条路用的文件（另一条路是 GitHub 上下文件、用户自己装）。和 compose.yaml 里的写法是同一个盒子：
# 官方干净的 Debian 12 + Node，里面只多一个工具站程序。装什么由模型在运行的时候自己决定，镜像里不预装。
#
# 构建（在放有 nas-mcp.mjs 的目录里）：
#   docker build -t <你的用户名>/zcode-nas:latest .
# 推到镜像商店：
#   docker push <你的用户名>/zcode-nas:latest
# 平时不用手敲：仓库里的 nas-image.yml（放到 .github/workflows/ 下） 会在打 nas-v 开头的标签时自动做这两步。

FROM node:24-bookworm-slim

COPY --chmod=644 nas-mcp.mjs /app/nas-mcp.mjs

# 钥匙（NAS_TOKEN）不写进镜像：每个人自己的，启动容器时给（见 docker-compose-镜像版.yml）。
ENV NAS_KEY_PAGE_MINUTES=10

WORKDIR /work
EXPOSE 8787

HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

ENTRYPOINT ["node", "/app/nas-mcp.mjs"]
