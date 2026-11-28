# 克克卡库同步（TauriTavern 扩展）

接收克克卡库通过安卓系统分享发来的 User 设定（persona），弹窗确认后导入 TauriTavern。

## 安装

TauriTavern 只能从匿名可访问的 http(s) Git 仓库安装扩展：

1. 把本目录推送到一个公开 Git 仓库（GitHub、Gitee 等均可）。
2. TauriTavern → 扩展 → 安装扩展 → 粘贴仓库地址（形如 `https://github.com/<用户>/kaku-tt-sync`，不要用网页 tree 地址）。
3. 安装后在扩展列表启用「克克卡库同步」，重载页面。

## 使用

1. 建议先打开 TauriTavern，让它在后台运行。
2. 在克克卡库：设置 → 链接互通 →「↑ 发送 User 设定到 TauriTavern」，或在 User 设定卡详情点「☁️ 推送 → 发送到 TauriTavern」。
3. TauriTavern 弹出「来自克克卡库的 User 设定」，为每项选择新建 / 覆盖 / 跳过，点「导入」。

TauriTavern 没在后台运行时，系统会重新启动它。这时 TauriTavern 会先把文件当角色卡导入并提示失败，随后本扩展弹窗，失败提示可以忽略。如果没有弹窗，到扩展设置里点「检查卡库发来的 User 设定」。

## 工作方式

- 包一层 `window.__TAURITAVERN_NATIVE_SHARE__.push`：文件名以 `kaku_persona_` 开头、且 PNG 里有 `kaku_persona` 文本块的分享由本扩展处理，其余交回 TauriTavern 原有导入。
- 冷启动兜底：加载后扫描应用缓存的 `share-target-imports/` 目录，处理过的文件名记在扩展设置里。
- 写入方式与 TauriTavern 自己的人设管理一致：`/api/avatars/upload` 上传头像，修改 `power_user.personas` / `persona_descriptions`，调用 `saveSettings()`。覆盖已有人设时保留它的角色锁定关系（`connections`）。

文件格式见克克卡库仓库 `docs/TAURITAVERN_ADAPTATION.md` 第 5 节。基于 TauriTavern 提交 `342b448` 的源码编写；包装 `push` 依赖 TauriTavern 的内部实现，上游改动后可能需要更新。

冷启动注意：TauriTavern 被分享唤醒时，分享 ID 只存在于当前进程内存，重启后丢失；无法从磁盘恢复。建议先打开 TauriTavern 再从卡库发送；若没有弹窗，从卡库重新发送即可。
