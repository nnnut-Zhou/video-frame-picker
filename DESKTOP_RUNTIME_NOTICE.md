# Windows 桌面版运行时说明

Windows x64 便携包随包提供 Electron 45.7.0（Chromium 156、Node.js 24）。使用者不需要安装 Electron、Chrome、Node.js 或 Python。需完整解压，不能仅复制可执行文件；运行 `VideoFramePicker.exe` 打开桌面窗口。应用并非通过外部浏览器启动。

- [Electron 官方版本信息](https://releases.electronjs.org/release/v45.7.0)
- [Electron 官方发布与 Windows x64 运行时](https://github.com/electron/electron/releases/tag/v45.7.0)
- [Windows x64 原始 ZIP](https://github.com/electron/electron/releases/download/v45.7.0/electron-v45.7.0-win32-x64.zip)
- [官方 SHA-256 清单](https://github.com/electron/electron/releases/download/v45.7.0/SHASUMS256.txt)
- Windows x64 原始 ZIP 的 SHA-256：`911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82`
- Linux x64 官方测试运行时 ZIP 的 SHA-256：`12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d`

便携包保留 Electron 自带的 `LICENSE` 和 `LICENSES.chromium.html`；项目自身许可证在 `VIDEO_FRAME_PICKER_LICENSE.txt`。我们仅重命名原样的 Electron 可执行文件，并将默认欢迎页置换为本应用。项目源代码仓库不存放这些运行时二进制。

维护者可在已取得官方 Windows x64 运行时 ZIP 后运行 `python build-desktop-portable.py electron-v45.7.0-win32-x64.zip` 离线重建。构建器固定文件顺序、时间戳和归档参数；在相同 Python/zlib 环境与相同输入上重复构建字节一致。便携 ZIP 本身没有独立的应用发布签名，核对来源和公布的 SHA-256 后再使用，不建议绕过系统安全策略。
