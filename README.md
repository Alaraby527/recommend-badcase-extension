# 推荐 Badcase 检查

在 Edge／Chrome 的授权业务页面中批量评测推荐结果。支持浏览器本地规则、可选模型辅助和人工复核。

## 下载与使用

打开[最新发布](https://github.com/Alaraby527/recommend-badcase-extension/releases/latest)或[直接下载安装包](https://github.com/Alaraby527/recommend-badcase-extension/releases/latest/download/badcase-extension.zip)。请选择 `badcase-extension.zip`，不要下载 GitHub 自动生成的 **Source code**。安装包可公开下载；访问和评测业务页面仍需本人获得相应授权。解压后，在浏览器扩展管理页使用「加载解压缩的扩展」，选择包含 `manifest.json` 的 `extension` 文件夹。

- [安装说明](release/安装说明.md)
- [发给 AI 的安装与使用提示词](<release/AI 使用提示词.md>)
- [完整判定标准](release/docs/rules-complete.md) · [规则速查表](release/docs/rule-table-review.md) · [模型判断和价格分级](release/docs/model-judgment-revision.md)

第 26 条看前三刷，其余规则看前两刷。第三刷缺失或不完整只影响第 26 条。17C、21、23、24 未执行，不参与结论；缺少必需证据不自动通过。

## 维护与发版

1. 更新 `apps/extension/` 中的代码与 `manifest.json` 版本号，同步 `release/` 里的安装说明、提示词和当前判定标准。新增扩展运行文件时，一并更新打包清单 `tools/package-extension.py`；按需更新 `.gitignore` 放行项。
2. 运行 `node --test tests/*.test.mjs` 和 `python3 tools/package-extension.py`，得到 `dist/badcase-extension.zip`。只使用虚构测试数据；不要提交业务原表、真实评测记录、截图、密钥或浏览器配置。
3. 提交并推送代码。给该提交打上与清单一致的 `v<版本号>` 标签并推送，例如 `git tag v0.6.8 && git push origin v0.6.8`。在 GitHub 用该标签创建 Release，将 `dist/badcase-extension.zip` 作为附件上传并标记为最新发布（也可使用 `gh release create v0.6.8 dist/badcase-extension.zip --verify-tag --latest`，将示例版本替换为本次版本）。附件名称保持为 `badcase-extension.zip`，这样最新发布的下载地址不变。ZIP 是本地加载包，不会自动更新已有扩展。
