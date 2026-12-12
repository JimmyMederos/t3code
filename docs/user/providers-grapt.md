# Grapt

Run [Grapt](https://github.com/StateEngine/grapt) in T3 Code over ACP with your signed-in Grapt connections, reasoning effort levels, Plan/Implement mode, and custom agents.

## Set up Grapt

1. Install the `grapt` CLI on the server machine and make sure it is on `PATH` (or set **Binary path** in Settings).
2. Sign in to one or more providers with `grapt login` (for example `grapt login chatgpt`, `grapt login openai`, or `grapt login anthropic`), then verify with `grapt auth status --json`.
3. Open **Settings → Providers**, enable **Grapt**, and refresh.

## Models, thinking levels, and agents

- **Models**: Probed live from your signed-in Grapt catalog over `grapt acp`, grouped by connected sub-provider with your Grapt default model pre-selected.
- **Thinking Level**: Models that expose Grapt effort variants automatically surface T3 Code's Thinking Level selector.
- **Agents**: Pick built-in or user agents from Grapt's **Agent** selector next to the model.
- **Plan / Build**: T3 Code's interaction mode toggle switches Grapt between `plan` and `implement` session modes.

## Permission modes

- **Supervised**: Prompts in T3 Code for edits and commands.
- **Auto-accept edits**: Approves file edits automatically while prompting for commands.
- **Full access**: Approves tool calls automatically.
