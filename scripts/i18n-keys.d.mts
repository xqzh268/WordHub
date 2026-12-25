export type UiKey = { key: string; where: string[]; context: string };
export type MessageKey = { key: string; where: string[] };
/** file 相对 apps/desktop/src；at 是带行号的仓库路径。 */
export type LooseText = { file: string; at: string; text: string };

export function scanDesktop(): {
  keys: UiKey[];
  /** 内置角色名，英文在 i18n/roles.ts。 */
  roles: string[];
  loose: LooseText[];
  /** 占位符与参数名对不上的调用。 */
  mismatched: string[];
};
export function scanMessages(uiKeys: readonly UiKey[]): MessageKey[];
export function collectKeys(): { ui: UiKey[]; messages: MessageKey[] };
