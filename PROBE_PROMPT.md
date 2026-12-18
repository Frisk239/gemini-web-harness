# Gemini 网页版沙盒能力探针（使用说明）

在 Gemini 网页版 / 本地文件夹模式中打开本文件夹（`gemini-web-harness`）后，直接把下面这段提示词发给 Gemini 即可：

---

```text
请帮我运行本工作区的环境探针，用来测试当前沙盒支持哪些工具和能力：
1. 在当前工作区根目录执行 `python3 tools/probe_env.py`（如果提示找不到 python3，再依次尝试 `python tools/probe_env.py` 或 `sh tools/probe_env.sh`）。
2. 把命令输出，以及 `.harness/probe_result.json` 的完整内容发给我。
3. 顺便用一句话告诉我：你在当前会话里自带了哪些工具能力（例如：读写本地文件、执行命令、网页搜索、画图/代码执行等），以及你修改文件后是否会自动同步到我的本地文件夹。
```

---

> 说明：该探针脚本为只读环境检查 + 仅在 `.harness/tmp` 内做本地 UTF-8 写入测试，不会读取环境变量密钥，也不会访问宿主机网络或外部服务。
