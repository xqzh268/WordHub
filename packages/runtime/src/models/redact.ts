/** 按实际密钥原文抹掉文本里的密钥。 */
export function redactKeys(
  text: string,
  keys: Iterable<string | undefined>,
): string {
  const values = [...keys]
    .map((key) => key?.trim())
    .filter((key): key is string => Boolean(key))
    // 先换长的，避免一个密钥是另一个的前缀时留下尾巴。
    .sort((a, b) => b.length - a.length);
  let result = text;
  for (const value of values) result = result.replaceAll(value, "[已隐藏]");
  return result;
}

/** 设置类接口返回的错误文本：除密钥原文外，再兜底抹掉 sk- 形式的片段。 */
export function redactSecrets(
  text: string,
  ...keys: Array<string | undefined>
): string {
  return redactKeys(text, keys).replaceAll(/sk-[A-Za-z0-9_-]+/gu, "[已隐藏]");
}
