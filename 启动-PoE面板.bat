@echo off
REM 启动 PoE Copilot 独立面板（http://127.0.0.1:4719/）
REM 依赖：node + pnpm；首次或代码改动后会自动构建 standalone 服务。
cd /d E:\worksrc\poe-copilot
if not exist packages\standalone\lib\server.js (
  echo [1/2] 构建 standalone 服务...
  call pnpm --filter @poe-copilot/standalone build || goto :error
)
echo [2/2] 启动 http://127.0.0.1:4719/
node packages\standalone\lib\server.js
goto :eof

:error
echo 构建失败，请检查 pnpm 是否可用。
pause
