import { m } from "../../i18n";

/** 裁决与问答的选项由后台生成并按中文判断：显示时翻译，传回去的仍是这里的原文。 */
export const CHOICES = {
  approve: m("批准"),
  reject: m("拒绝"),
  accept: m("接受修改"),
  keep: m("保留原文"),
  retry: m("重新发起"),
};

export const INTAKE_CHOICES = {
  confirm: m("确认并写入"),
  edit: m("继续修改"),
  skip: m("跳过"),
};
