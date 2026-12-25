import type { FactGraphNode } from "@wordhub/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Impact } from "../renderer/components/graph/impact";
import { setEnglishTables, setLocale } from "./core";

const ENGLISH = {
  写手: "Writer",
  评审: "Reviewer",
  "写一部唐代悬疑短篇，主角是个不良人": "Write a Tang-dynasty mystery",
  请评审当前章节的一致性: "Review this chapter for consistency",
  "定稿 {path}": "Finalize {path}",
  新会话: "New session",
  "新会话 {n}": "New session {n}",
  未命名项目: "Untitled project",
  "@评审 我打算改动{label}的设定，请核对{where}里受影响的地方。":
    "@Reviewer I plan to change {label}. Please check {where}.",
} as const;

const invoke = vi.fn(async (_command: string, _payload?: unknown) => undefined);
const saved = new Map<string, string>();
vi.stubGlobal("window", { location: { search: "" }, wordhub: { invoke } });
vi.stubGlobal("localStorage", {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => void saved.set(key, value),
});

const { useWorkbench } = await import("../renderer/state/store");
const { loadPrefs } = await import("../renderer/state/prefs");
const {
  agentByName,
  agentName,
  registerCustomAgents,
  routeMessage,
  showMentions,
  toBackendMentions,
} = await import("../renderer/lib/agents");
const { commandLabel, finalizeCommand, reviewCommand, toBackendCommand } =
  await import("../renderer/lib/commands");
const { reviewRequest } = await import("../renderer/components/graph/impact");
const { projectTitle, sessionTitle } = await import("../renderer/lib/names");

const custom = {
  id: "proof",
  name: "校对",
  color: "",
  role: "作者写的说明",
  model: "",
  reasoning: "",
};

beforeEach(() => {
  setEnglishTables(ENGLISH);
  setLocale("en");
  invoke.mockClear();
  registerCustomAgents([]);
});
afterEach(() => {
  setEnglishTables();
  setLocale("zh");
});

describe("@ 提及", () => {
  it("两种写法都认，英文不分大小写", () => {
    for (const text of ["@写手 续写", "@Writer 续写", "@writer 续写"])
      expect(routeMessage(text)).toMatchObject({
        agent: { id: "writer" },
        body: "续写",
      });
    setLocale("zh");
    expect(agentByName("WRITER")?.id).toBe("writer");
  });

  it("发给后台用中文名，显示时按界面语言；认不出的不动", () => {
    expect(toBackendMentions("@Writer 和 @reviewer 看看 @nobody")).toBe(
      "@写手 和 @评审 看看 @nobody",
    );
    expect(showMentions("@写手 和 @评审 看看")).toBe(
      "@Writer 和 @Reviewer 看看",
    );
    setLocale("zh");
    expect(showMentions("@写手 看看")).toBe("@写手 看看");
  });

  it("自建角色的名字不翻译，与内置英文名相同时以自建的为准", () => {
    registerCustomAgents([custom, { ...custom, id: "mine", name: "Writer" }]);
    expect(agentName(custom)).toBe("校对");
    expect(routeMessage("@Writer 续写").agent.id).toBe("mine");
    expect(toBackendMentions("@校对 @Writer 看看")).toBe("@校对 @Writer 看看");
  });
});

describe("界面替作者写好的话", () => {
  it("显示英文，发出去仍是后台认得的中文", () => {
    expect(reviewCommand(false)).toBe("请评审当前章节的一致性");
    expect(finalizeCommand("chapters/第三章.md")).toBe(
      "定稿 chapters/第三章.md",
    );
    expect(toBackendCommand("Write a Tang-dynasty mystery")).toBe(
      "写一部唐代悬疑短篇，主角是个不良人",
    );
    expect(
      toBackendCommand("Write a Tang-dynasty mystery in ten chapters"),
    ).toBe("写一部唐代悬疑短篇，主角是个不良人 in ten chapters");
    expect(toBackendCommand("Write something else")).toBe(
      "Write something else",
    );
    expect(commandLabel("请评审当前章节的一致性")).toBe(
      "Review this chapter for consistency",
    );
    expect(commandLabel("定稿 chapters/第三章.md")).toBe(
      "Finalize chapters/第三章.md",
    );
    expect(commandLabel("定稿吧")).toBe("定稿吧");
  });

  it("图谱里请评审核对的话：输入框与记录显示英文，发出去是中文", () => {
    const shown = reviewRequest(
      { kind: "person", label: "裴照" } as FactGraphNode,
      { chapters: [{ label: "第三章" }, { label: "第五章" }] } as Impact,
      false,
    );
    expect(shown).toBe(
      "@Reviewer I plan to change 裴照. Please check Chapter 3, Chapter 5.",
    );
    const sent = toBackendCommand(`${shown}\n他改用左手`);
    expect(sent).toBe(
      "@评审 我打算改动裴照的设定，请核对第三章、第五章里受影响的地方。\n他改用左手",
    );
    expect(commandLabel(sent)).toBe(`${shown}\n他改用左手`);
  });

  it("英文界面里点起手式再发送，后台收到中文与中文角色名", async () => {
    useWorkbench.setState({ activeRunId: null });
    await useWorkbench.getState().send("Write a Tang-dynasty mystery");
    useWorkbench.setState({ activeRunId: null });
    await useWorkbench.getState().send("@Writer 续写");
    const started = invoke.mock.calls
      .filter(([command]) => command === "run.start")
      .map(([, payload]) => payload);
    expect(started).toMatchObject([
      {
        prompt: "写一部唐代悬疑短篇，主角是个不良人",
        rawPrompt: "写一部唐代悬疑短篇，主角是个不良人",
        agentId: "planner",
      },
      { prompt: "续写", rawPrompt: "@写手 续写", agentId: "writer" },
    ]);
  });
});

describe("默认名", () => {
  it("只翻译后台起的默认名，作者起的不动", () => {
    expect(sessionTitle("新会话")).toBe("New session");
    expect(sessionTitle("新会话 3")).toBe("New session 3");
    expect(sessionTitle("写手")).toBe("写手");
    expect(projectTitle("未命名项目")).toBe("Untitled project");
    expect(projectTitle("写手")).toBe("写手");
  });
});

describe("切换语言", () => {
  it("只改偏好并记住，草稿、会话与正在进行的运行都不动", () => {
    useWorkbench.setState({ composer: "写到一半", activeRunId: "run_1" });
    const before = useWorkbench.getState();
    before.setLocale("en");
    const after = useWorkbench.getState();
    expect(after.locale).toBe("en");
    expect({ ...after, locale: before.locale }).toEqual(before);
    after.setTheme("dark");
    expect(loadPrefs()).toEqual({
      theme: "dark",
      reading: "serif",
      locale: "en",
    });
  });

  it("没有记录或记录无效时跟随系统", () => {
    saved.set("wordhub.prefs", '{"locale":"fr"}');
    expect(loadPrefs().locale).toBe("system");
    saved.clear();
    expect(loadPrefs().locale).toBe("system");
  });
});
