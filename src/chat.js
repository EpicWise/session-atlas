// Continue a Claude Code session from the browser through the Agent SDK.
// Emits small JSON events; permission prompts are handed to `ask` and wait for
// the person's answer in the page.

const SUMMARY_KEYS = ["file_path", "notebook_path", "path", "pattern", "url", "query", "command", "description", "prompt", "skill"];
const summary = input => {
  for (const k of SUMMARY_KEYS) if (input && input[k]) return String(input[k]).replace(/\s+/g, " ").slice(0, 160);
  return "";
};

async function runChat({ sessionId, cwd, message, fork, at, emit, ask, abortController }) {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const q = query({
    prompt: message,
    options: {
      resume: sessionId,
      forkSession: Boolean(fork),
      ...(at ? { resumeSessionAt: at } : {}),
      cwd,
      abortController,
      includePartialMessages: true,
      // Every call that would prompt in the terminal prompts here instead.
      permissionMode: "default",
      systemPrompt: { type: "preset", preset: "claude_code" },
      canUseTool: async (toolName, input, { suggestions, blockedPath }) => {
        const answer = await ask({ toolName, input, blockedPath });
        if (answer === "always") return { behavior: "allow", updatedInput: input, updatedPermissions: suggestions || [] };
        if (answer === "allow") return { behavior: "allow", updatedInput: input };
        return { behavior: "deny", message: "The user denied this in Session Atlas." };
      },
    },
  });

  for await (const m of q) {
    // Progress: what Claude Code is doing before and between visible output.
    if (m.type === "system" && m.subtype === "init") {
      emit({ type: "init", sessionId: m.session_id, model: m.model, tools: m.tools?.length || 0 });
    } else if (m.type === "system" && m.subtype === "status") {
      emit({ type: "status", status: m.status }); // "requesting" | "compacting" | null
    } else if (m.type === "system" && m.subtype === "thinking_tokens") {
      emit({ type: "thinking", tokens: m.estimated_tokens });
    } else if (m.type === "system" && m.subtype === "api_retry") {
      emit({ type: "retry", attempt: m.attempt, delayMs: m.retry_delay_ms });
    } else if (m.type === "system" && m.subtype === "task_started") {
      emit({ type: "subagent", description: m.description || "" });
    } else if (m.type === "system" && m.subtype === "compact_boundary") {
      emit({ type: "status", status: "compacted" });
    } else if (m.type === "tool_progress" && !m.parent_tool_use_id) {
      emit({ type: "tool_progress", name: m.tool_name, seconds: m.elapsed_time_seconds });
    } else if (m.type === "stream_event" && !m.parent_tool_use_id) {
      const e = m.event;
      if (e.type === "content_block_delta" && e.delta?.type === "text_delta") emit({ type: "delta", text: e.delta.text });
      if (e.type === "content_block_start" && e.content_block?.type === "text") emit({ type: "text_start" });
      if (e.type === "content_block_start" && e.content_block?.type === "thinking") emit({ type: "thinking", tokens: null });
    } else if (m.type === "assistant" && !m.parent_tool_use_id) {
      for (const b of m.message?.content || []) {
        if (b.type === "tool_use") emit({ type: "tool", id: b.id, name: b.name, summary: summary(b.input) });
      }
    } else if (m.type === "user" && !m.parent_tool_use_id && Array.isArray(m.message?.content)) {
      for (const b of m.message.content) {
        if (b.type === "tool_result") emit({ type: "tool_result", id: b.tool_use_id, isError: Boolean(b.is_error) });
      }
    } else if (m.type === "result") {
      emit({
        type: "result",
        ok: m.subtype === "success",
        sessionId: m.session_id,
        costUsd: m.total_cost_usd ?? null,
        error: m.subtype === "success" ? null : (m.errors || []).join("; ") || m.subtype,
      });
    }
  }
}

module.exports = { runChat };
