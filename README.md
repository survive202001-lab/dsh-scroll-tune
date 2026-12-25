# dsh-scroll-tune

给 DeepSeek Harness（DSH）桌面端 / Web GUI 的对话区换一层**精确、可调的滚轮手感**。不改官方代码，不碰 `app.asar`；纯前端插件，无 npm 依赖、无网络请求、无数据上传。

> 当前版本：**v1.0.0**。针对 DSH `0.3.x` 的 Web 对话界面编写，属于社区插件，不是 DeepSeek 官方组件。

## 安装

### 从 GitHub 安装

在 DSH 插件管理界面选择从 GitHub / 本地目录添加，或使用当前 DSH 版本支持的 CLI（参数以本机 `dsh plugin --help` 为准）：

```powershell
dsh plugin --profile desktop add github:survive202001-lab/dsh-scroll-tune
```

安装后请**完全退出并重新启动 DSH**（从托盘或任务栏退出后再打开）。更新插件版本后也建议完整重启；只在开发调试时修改已加载的 `lib/client.js`，才可以刷新页面（Ctrl+R）后生效。

安装后把鼠标放在对话滚动区里滚一格，即可使用新的滚轮手感。无需额外配置。

### 从 Release 包安装

从 [Releases](https://github.com/survive202001-lab/dsh-scroll-tune/releases) 下载 `.tgz`，解压后通过 DSH 的本地插件安装入口指向解压目录即可；同样需要重启 DSH。

## 默认手感

| 操作 | 效果 |
| --- | --- |
| 滚轮一格 | 64px（较原生约 100px 更细） |
| 连续快滚 | 多次增量合并成**一次**连续滑动 |
| 动画 | 默认平滑：55ms 时间常数，短缓出，不冲过头 |
| Shift + 滚轮 | ×4 长文跳转 |
| Alt + 滚轮 | ×0.5（一格 32px）触控板/精细调整 |
| Ctrl + Shift + M | 在平滑（smooth）与直落（snap）两种手感之间切换 |
| Ctrl + Shift + ↑ / ↓ | 手动微调每格步长 ±8px |
| Ctrl + Shift + 0 | 恢复默认步长、动画与模式 |

直落模式（`snap`）是一格一次瞬移，像传统 Windows 滚动一样一板一眼。

命中条件：光标位于 DSH 对话滚动区（`[data-conversation-scroll]`）内。滚轮事件由插件自己处理并写入 `scrollTop`，因此宿主看到的是普通阅读位移，不会继续把视图拉回底部。滚轮事件不会阻止冒泡，宿主自己的「用户正在阅读」判断仍会触发。内层可滚动元素（代码块、下拉、弹层）优先，不劫持它们的滚动。

如果位置被其他输入改变（拖滚动条、键盘、宿主跳转到最新消息），插件的平移动画会立即收手，不与宿主动作抢控制权。

## 运行时调节

在页面开发者工具 Console 中可以使用：

```js
dshScrollTune.config()                      // 查看当前值
dshScrollTune.set({ notchPx: 48 })          // 一格 48px
dshScrollTune.set({ tauMs: 80 })            // 更绵的缓动（越小越跟手）
dshScrollTune.set({ mode: 'snap' })         // 切成一格一次瞬移
dshScrollTune.set({ accel: [1, 1.8, 2.6] }) // 可选：快滚逐级加速（默认 [1, 1, 1] 不加速）
dshScrollTune.reset()                       // 恢复默认并清除本地覆盖
```

配置保存在浏览器本机的 `localStorage['dsh.scrollTune']`，不上传，也不写入 DSH 会话或 profile。

## 隐私与权限

- 只有客户端代码：一个宿主侧空插件入口，加上浏览器侧的滚轮处理。
- 不注册网络请求、不运行子进程、不读写文件、不修改 DSH 安装目录。
- 除 `localStorage['dsh.scrollTune']` 的用户偏好外，不保存任何内容。

## 兼容性与限制

- 面向 DSH `0.3.x` 桌面端 / Web 的对话视图。依赖 DSH 现有的 `[data-conversation-scroll]` 标记；如果上游改变 DOM 结构或样式，可能需要更新选择器。
- 只影响对话区的鼠标滚轮，不改动编辑器、终端、弹窗等其他区域。
- 插件不修改官方程序，但 DSH 升级后建议先确认实际滚动行为是否仍符合预期。

## 开发与自检

```powershell
node verify.mjs      # 或 npm test
```

自检在模拟的 DOM/事件环境里覆盖插件注册契约、滚轮像素换算、平滑与直落行为，不需要联网或启动完整 DSH。

## 卸载

优先在 DSH 插件管理界面中移除本插件并重启。手动卸载时，删除 profile 中的插件依赖/加载项以及本插件注入的样式与监听即可；本插件没有独立数据目录，`localStorage['dsh.scrollTune']` 可留在浏览器内，也可手动清除。

## License

[MIT](LICENSE)
