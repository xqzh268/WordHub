/**
 * 内置角色的英文名。单列一张表：“编辑”作角色名是 Editor，作按钮是 Edit，
 * 不能与界面文案共用一个键。
 */
export const ROLE_NAMES = {
  纲领: "Planner",
  调研: "Researcher",
  写手: "Writer",
  编辑: "Editor",
  评审: "Reviewer",
  史官: "Chronicler",
  记录员: "Recorder",
} as const;
export type RoleName = keyof typeof ROLE_NAMES;

/** 标记角色名，返回中文；显示处用 tm。 */
export const role = (name: RoleName): string => name;
