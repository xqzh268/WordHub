/**
 * 不经过 t / m / tm / rich 的中文，逐条说明原因。coverage.test.ts 按“文件 + 文字”核对：
 * 没列在这里的会报错，列了却已经不存在的也会报错。不写 texts 表示整个文件。
 */
export const UNTRANSLATED: ReadonlyArray<{
  file: string;
  texts?: readonly string[];
  reason: string;
}> = [
  {
    file: "i18n/core.ts",
    texts: ["[i18n] 缺英文：{}"],
    reason: "开发时的控制台提示",
  },
  {
    file: "i18n/format.ts",
    texts: ["{} 万", "、", "，", "；"],
    reason: "只在中文界面使用的单位与连接符，英文另有写法",
  },
  {
    file: "i18n/tm.ts",
    texts: [
      "/^第\\s*([零〇一二两三四五六七八九十百千万\\d]+)\\s*([章回节])(?=$|[\\s·:：《])/u",
      "([^。；\\n]*?)",
      "节",
      "/^([\\d,]+) 字$/u",
      "/^(\\d+(?:\\.\\d+)?)\\s*万$/u",
      "{}。",
      "/^([^。；\\n]*?\\.\\w+(?::\\d+|:)) (.+)$/u",
      "/^([^。；\\n]*?\\.\\w+) (.+)$/u",
      "/^([^：。；\\n]+)：([\\s\\S]+)$/u",
      "/^([^（）]+)（(.+)）$/u",
      "/^[^。；\\n]*$/u",
      "、",
      "/([\\s\\S]*?)(。| · |；|\\n|$)/gu",
      "。",
      "；",
    ],
    reason: "识别后台中文的章号、单位、标点与断句",
  },
  {
    file: "main/index.ts",
    texts: [
      "文枢-M0-中文路径",
      "请严格完成两次工具调用后再回答：先调用工具传入‘第一次’，再调用工具传入‘第二次’。",
    ],
    reason: "--wordhub-pi-spike 自检用的目录与提示词，不显示",
  },
  {
    file: "main/pi-worker-host.ts",
    texts: ["[wordhub-worker] 发送失败"],
    reason: "控制台日志",
  },
  {
    file: "main/updater.ts",
    texts: ["[wordhub-updater] 静默检查更新失败"],
    reason: "控制台日志",
  },
  {
    file: "renderer/components/chat/ApprovalCard.tsx",
    texts: ["过期"],
    reason: "识别后台写进记录的裁决结果",
  },
  {
    file: "renderer/components/chat/Entry.tsx",
    texts: ["/^上下文较长，/u"],
    reason: "识别哪一种说明行，它的详情是模型原文",
  },
  {
    file: "renderer/components/chat/toolSummary.ts",
    texts: ["/^第 \\d+ 条$/u"],
    reason: "识别后台拼的步骤对象，与作者的检索词区分",
  },
  {
    file: "renderer/components/ExportPanel.tsx",
    texts: ["宋体", "楷体"],
    reason: "写进 Word 文件的字体名",
  },
  {
    file: "renderer/components/graph/Interview.tsx",
    texts: ["{}：{}"],
    reason: "写进项目里采访记录的依据",
  },
  {
    file: "renderer/components/Paper.tsx",
    texts: ["外部修改"],
    reason: "识别后台报错，决定是否进入冲突处理",
  },
  {
    file: "renderer/components/references/BookInfo.tsx",
    texts: ["/[,，;；\\n]/u", "/[,，;；]/u"],
    reason: "拆分作者输入的标签，中英文标点都认",
  },
  {
    file: "renderer/components/references/Reader.tsx",
    texts: ["《{}》{}"],
    reason: "引文出处，随引文写进输入框、剪贴板与文风示范文件",
  },
  {
    file: "renderer/components/Settings.tsx",
    texts: ["暮鼓三百声，坊门次第而闭。The night begins.", "中文"],
    reason: "看中英文字形的示例；语言名用自己的语言写",
  },
  {
    file: "renderer/lib/commands.ts",
    texts: [
      "/^定稿 (.+\\.(?:md|markdown|txt|tex))$/u",
      "/^@评审 我打算改动.+，请核对.+里受影响的地方。$/u",
    ],
    reason: "识别聊天记录里由按钮发出的指令",
  },
  {
    file: "renderer/lib/demo.ts",
    reason: "设计预览用的示例作品，内容都是作者与角色写的",
  },
  {
    file: "renderer/lib/names.ts",
    texts: ["/^新会话(?: (\\d+))?$/u"],
    reason: "识别后台存的默认会话名",
  },
  {
    file: "renderer/components/graph/impact.ts",
    texts: ["、"],
    reason: "发给后台的中文原文里的章节列表",
  },
  {
    file: "renderer/state/chapters.ts",
    texts: ["章回", "^{}\\s*[·:：—\\-]?\\s*"],
    reason: "从文件名与正文标题里识别章号",
  },
  {
    file: "renderer/state/instant-preview.ts",
    texts: [
      "公式",
      "/^[\\p{Script=Han}，、；。！？：“”（）《》]+$/u",
      "/^[\\p{Script=Han}a-zA-Z0-9 ，、；。！？：“”（）《》,.!?-]+$/u",
    ],
    reason: "识别论文里的中文段落；“公式”是比对时的占位",
  },
  {
    file: "renderer/state/intakeHandlers.ts",
    texts: ["；"],
    reason: "说明行存中文，显示时由 tm 翻译",
  },
  {
    file: "renderer/state/store.ts",
    texts: ["、", "；"],
    reason: "说明行与报错存中文，显示时由 tm 翻译",
  },
];
