import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const SQLITE_BUSY = 5;

// SQLite 仅提供跨进程互斥，不存配置。锁文件要保留：删除后新旧写入者可能锁住不同文件。
// 连接关闭或进程退出时系统释放锁，不需要判断持有者是否已崩溃。
export async function withConfigLock<T>(filePath: string, write: () => Promise<T>): Promise<T> {
  await mkdir(dirname(filePath), { recursive: true });
  const lock = new DatabaseSync(`${filePath}.lock`);
  try {
    const deadline = performance.now() + 5000;
    for (;;) {
      try {
        lock.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if (
          !(error instanceof Error && "errcode" in error && error.errcode === SQLITE_BUSY) ||
          performance.now() >= deadline
        )
          throw error;
        // 同进程的持锁者可能正在等异步文件操作，不能阻塞事件循环。
        await delay(20);
      }
    }
    return await write();
  } finally {
    lock.close();
  }
}
