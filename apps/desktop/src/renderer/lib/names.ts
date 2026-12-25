import { m, t } from "../../i18n";

const UNTITLED_PROJECT = m("未命名项目");

/** 项目名与会话名由作者起，照原样显示；只有默认名随界面语言变。 */
export const projectTitle = (name: string): string =>
  name === UNTITLED_PROJECT ? t(name) : name;

export function sessionTitle(title: string): string {
  const match = /^新会话(?: (\d+))?$/u.exec(title);
  if (!match) return title;
  return match[1] ? t("新会话 {n}", { n: match[1] }) : t("新会话");
}
