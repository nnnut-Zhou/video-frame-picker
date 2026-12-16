# 第三方运行时说明

Windows x64 便携包在 `runtime/` 原样分发 Python Software Foundation 的 **CPython 3.14.11 Windows embeddable package (64-bit)**。其中 `runtime/LICENSE.txt` 是原发行包自带的完整许可和第三方声明；应用自身的许可另见根目录 `LICENSE`。运行时未重新编译、签名或改写，未包含在本仓库源代码中。应用通过 Windows Shell API 调用系统自带的目录选择和文件资源管理器，不分发 Windows 系统组件。

- [Python 官方发布页（含 SHA-256 和软件物料清单）](https://www.python.org/downloads/release/python-31411/)
- 官方包：`https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip`
- 官方 SHA-256：`52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964`
- [Python.org 的 Sigstore 验证说明](https://www.python.org/downloads/metadata/sigstore/)。发布者：`hugo@python.org`；OIDC：`https://github.com/login/oauth`。
