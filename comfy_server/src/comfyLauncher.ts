import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import type { ServerConfig } from './config.js';

/** 随服务启动 ComfyUI（配置 comfyAutoStart/comfyAppPath）：comfyBaseUrl 可达视为已在运行，跳过。 */
export async function ensureComfyRunning(config: ServerConfig): Promise<void> {
  if (!config.comfyAutoStart) return;
  const appPath = config.comfyAppPath.trim();
  if (!appPath) return;
  if (await comfyReachable(config.comfyBaseUrl)) return;
  try {
    await access(appPath);
  } catch {
    console.error(`[comfy] ComfyUI 启动器不存在：${appPath}（已跳过自动拉起）`);
    return;
  }
  spawn(appPath, [], { detached: true, stdio: 'ignore' }).unref();
  console.log(`[comfy] ComfyUI 未在运行，已后台拉起：${appPath}`);
}

async function comfyReachable(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(baseUrl, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}
