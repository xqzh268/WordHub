import { rename } from "node:fs/promises";

/** Windows 上目标正被读取、索引或杀毒扫描时，覆盖会短暂报这些错误。 */
const TRANSIENT = new Set(["EPERM", "EACCES", "EBUSY"]);
const DEFAULT_TIMEOUT_MS = 3000;

/**
 * 用临时文件原子替换目标；目标被短暂占用时退避重试，超时后抛出原始错误。
 * beforeRetry 在每次重试前调用，用于重新核对目标内容，抛错即放弃替换。
 */
export async function replaceFile(
  temporary: string,
  target: string,
  options: {
    timeoutMs?: number;
    beforeRetry?: () => void | Promise<void>;
  } = {},
): Promise<void> {
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  for (let delay = 5; ; delay = Math.min(delay * 2, 100)) {
    try {
      await rename(temporary, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!TRANSIENT.has(code) || Date.now() + delay > deadline) throw error;
      // 加入抖动，避免与固定间隔的读取者一直撞在一起
      await new Promise((resolve) =>
        setTimeout(resolve, delay * (0.5 + Math.random())),
      );
      await options.beforeRetry?.();
    }
  }
}
