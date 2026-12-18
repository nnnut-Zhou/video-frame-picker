# Electron 回归测试 · Electron regression tests

仅作开发者验证，不是运行软件的前置条件。使用 Linux x64 Electron（版本见 [运行时说明](../DESKTOP_RUNTIME_NOTICE.md)）、Node.js、可由 Node 加载的 `playwright`，以及 PATH 中的 FFmpeg（含 `libx264`）和 Python 3。两项测试只使用本地自动生成的 MP4；不访问网络、真实素材目录或当前用户项目。目录选择和系统菜单由测试模拟；鼠标、键盘、解码、SQLite 和 ZIP 导出由实际 Electron 执行。

Linux developer tests. Run from the repository root; use an existing `playwright` installation and the same Electron release as the package. The optional final argument is the app directory (for example `VideoFramePicker/resources/app` extracted from a Windows ZIP); the Linux binary remains the test runner, not the Windows executable. Set `VFP_KEEP_QA_DIR=1` to retain temporary fixtures and screenshots.

```sh
export ELECTRON_EXECUTABLE=/absolute/path/to/electron
node tests/v019-pointer.cjs
node tests/v019-corners.cjs
```
