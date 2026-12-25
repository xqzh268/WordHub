import { Fragment, type ReactNode } from "react";
import { type Params, fill, getLocale, template } from "./core";

/** 整句里夹标签或按钮：<1>…</1> 交给 nodes[0]，依次类推；英文里标签的先后可以不同。 */
export function rich(
  text: string,
  nodes: ReadonlyArray<(content: string) => ReactNode>,
  params?: Params,
): ReactNode {
  const grouped = getLocale() === "en";
  // 先按标签拆开再代入，参数里出现尖括号也不会被当成标签
  return template(text, params)
    .split(/(<\d+>[\s\S]*?<\/\d+>)/u)
    .map((part, index) => {
      const tag = /^<(\d+)>([\s\S]*)<\/\1>$/u.exec(part);
      const node = tag ? nodes[Number(tag[1]) - 1] : undefined;
      return (
        <Fragment key={index}>
          {node
            ? node(fill(tag![2]!, params, grouped))
            : fill(part, params, grouped)}
        </Fragment>
      );
    });
}
