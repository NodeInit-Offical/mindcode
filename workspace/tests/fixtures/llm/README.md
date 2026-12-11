# LLM 录制夹具

T0-04 当前没有真实 API Key，这里的文件是**按协议形状构造的合成录制**，不是真实厂商响应。
拿到 Key 后，用 `tests/live` 的录制脚本抓取真实 SSE，替换同名文件内容即可，契约测试无需改动。

## 格式

- 每行一个 JSON 值，对应一个 SSE `data:` 载荷。
- 对象载荷会按 `type` 字段补 `event:` 行（Anthropic 需要）；OpenAI 分片没有 `type`，只有 `data:`。
- 字符串 `"[DONE]"` 原样写成 `data: [DONE]`。
- 测试读取文件后通过 `createReplayFetch()` 转成 SSE 字节流，并按 1/3/64 字节等粒度切分，覆盖 UTF-8 与 JSON 分片边界。

## 现有场景

| 文件 | 覆盖 |
| --- | --- |
| `openai-text-tool.jsonl` | 文本 + 单工具调用 + 工具参数分片 + usage + `finish_reason=tool_calls` |
| `openai-reasoning.jsonl` | `reasoning_content` 增量 + 文本 + usage |
| `anthropic-text-tool.jsonl` | 多段文本 + `tool_use` + 参数增量 + `stop_reason=tool_use` + usage |
