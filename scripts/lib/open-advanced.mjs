/** 设置页的服务商详情默认收起“高级设置”（接口地址、模型目录、编辑与移除）；操作这些之前先展开。 */
export async function openAdvanced(page, providerId) {
  const panel = page
    .getByTestId(`provider-detail-${providerId}`)
    .getByTestId("provider-advanced");
  await panel.waitFor();
  if (!(await panel.evaluate((node) => node.open)))
    await panel.locator("summary").first().click();
}
