import { registerHooks } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

// Node 直接加载当前源码，不依赖上一次打包的产物。
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith(".ts") && specifier.endsWith(".js")) {
      return next(specifier.slice(0, -3) + ".ts", context);
    }
    return next(specifier, context);
  },
});

const { ConfigStore } = await import("../../src/config.ts");
const { emptyConfig } = await import("../../src/schema.ts");
class SlowWriter extends ConfigStore {
  async read(mode) {
    const current = await super.read(mode);
    // 放大读取旧版本到替换文件之间的竞争窗口。
    await delay(300);
    return current;
  }
}
const config = emptyConfig();
config.schemes.push({ id: process.argv[3], title: process.argv[3], groups: [] });
const result = await new SlowWriter(process.argv[2]).save(0, config);
process.stdout.write(JSON.stringify(result));
