// 真实模型测试的统一模型配置：为节约成本，测试里所有子代理一律使用测试渠道的模型
// （见 test-channel.mjs）。通过项目级 .wordhub/agent-models.json 覆盖，不改产品默认分配。
// 需要用产品默认模型跑对照时，设置环境变量 WORDHUB_TEST_FULL_MODELS=1（另需 DEEPSEEK_API_KEY）。
import fs from "node:fs";
import path from "node:path";
import { fullModels, resolveTestChannel } from "./test-channel.mjs";

const AGENTS = {
  planner: "high",
  writer: "high",
  editor: "low",
  reviewer: "high",
  observer: "low",
  researcher: "high", // 仅学术项目有；漏掉会用到默认的付费模型
};

export const usesTestModel = () => !fullModels();

export function writeTestModelOverrides(
  projectFolder,
  channel = usesTestModel() ? resolveTestChannel() : undefined,
) {
  if (!usesTestModel()) return false;
  if (!channel) throw new Error("没有测试渠道，无法写入测试模型覆盖");
  const dir = path.join(projectFolder, ".wordhub");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "agent-models.json"),
    JSON.stringify(
      Object.fromEntries(
        Object.entries(AGENTS).map(([name, reasoning]) => [
          name,
          { provider: channel.id, id: channel.model, reasoning },
        ]),
      ),
      null,
      2,
    ),
    "utf8",
  );
  return true;
}
