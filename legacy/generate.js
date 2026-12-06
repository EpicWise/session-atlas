#!/usr/bin/env node

/**
 * Claude Code Session Dashboard
 *
 * No external dependencies.
 *
 * Usage:
 *   node generate.js
 *
 * Optional:
 *   node generate.js /path/to/.claude/projects
 *
 * Output:
 *   claude-sessions.html
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const CLAUDE_PROJECTS =
  process.argv[2] ||
  path.join(os.homedir(), ".claude", "projects");

const OUTPUT =
  process.argv[3] ||
  path.join(process.cwd(), "claude-sessions.html");

// ------------------------------------------------------------
// Utilities
// ------------------------------------------------------------

function safeRead(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function walk(dir) {
  const results = [];

  if (!fs.existsSync(dir)) {
    return results;
  }

  let entries;

  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    // Ignore obvious non-session/internal directories.
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name.startsWith(".")
    ) {
      continue;
    }

    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      results.push(...walk(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      results.push(fullPath);
    }
  }

  return results;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function truncate(value, max = 300) {
  value = String(value || "")
    .replace(/\s+/g, " ")
    .trim();

  if (value.length <= max) {
    return value;
  }

  return value.slice(0, max - 1) + "…";
}

function formatDate(timestamp) {
  if (!timestamp) return "Unknown";

  const d = new Date(timestamp);

  if (Number.isNaN(d.getTime())) {
    return "Unknown";
  }

  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function relativeTime(timestamp) {
  if (!timestamp) return "";

  const d = new Date(timestamp);

  if (Number.isNaN(d.getTime())) return "";

  const diff = Date.now() - d.getTime();

  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return "just now";
  if (diff < hour) return `${Math.floor(diff / minute)}m ago`;
  if (diff < day) return `${Math.floor(diff / hour)}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;

  return formatDate(timestamp);
}

function fileSize(file) {
  try {
    const stat = fs.statSync(file);

    if (stat.size < 1024) {
      return `${stat.size} B`;
    }

    if (stat.size < 1024 * 1024) {
      return `${(stat.size / 1024).toFixed(1)} KB`;
    }

    return `${(stat.size / 1024 / 1024).toFixed(1)} MB`;
  } catch {
    return "";
  }
}

// ------------------------------------------------------------
// Extract text from Claude messages
// ------------------------------------------------------------

function extractText(content) {
  if (!content) return "";

  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map(item => {
        if (!item) return "";

        if (typeof item === "string") {
          return item;
        }

        if (item.type === "text") {
          return item.text || "";
        }

        if (item.type === "input_text") {
          return item.text || "";
        }

        return "";
      })
      .filter(Boolean)
      .join("\n");
  }

  if (typeof content === "object") {
    if (typeof content.text === "string") {
      return content.text;
    }

    if (content.content) {
      return extractText(content.content);
    }
  }

  return "";
}

// ------------------------------------------------------------
// Identify message roles
// ------------------------------------------------------------

function getRole(record) {
  if (!record || typeof record !== "object") {
    return null;
  }

  if (record.type === "user") {
    return "user";
  }

  if (record.type === "assistant") {
    return "assistant";
  }

  if (record.role === "user") {
    return "user";
  }

  if (record.role === "assistant") {
    return "assistant";
  }

  if (record.message && record.message.role) {
    return record.message.role;
  }

  return null;
}

function getTimestamp(record) {
  if (!record) return null;

  return (
    record.timestamp ||
    record.created_at ||
    record.createdAt ||
    record.message?.timestamp ||
    null
  );
}

function getMessageText(record) {
  if (!record) return "";

  if (record.message) {
    return extractText(record.message.content);
  }

  if (record.content) {
    return extractText(record.content);
  }

  return "";
}

// ------------------------------------------------------------
// Tool extraction
// ------------------------------------------------------------

function extractToolNames(record) {
  const names = [];

  function inspect(value) {
    if (!value) return;

    if (Array.isArray(value)) {
      for (const item of value) {
        inspect(item);
      }
      return;
    }

    if (typeof value !== "object") {
      return;
    }

    if (
      value.type === "tool_use" ||
      value.type === "tool_call"
    ) {
      const name =
        value.name ||
        value.tool_name ||
        value.toolName;

      if (name) {
        names.push(name);
      }
    }

    if (value.tool_name) {
      names.push(value.tool_name);
    }

    if (value.toolName) {
      names.push(value.toolName);
    }

    if (value.name && value.type?.includes("tool")) {
      names.push(value.name);
    }

    if (value.content) {
      inspect(value.content);
    }

    if (value.message) {
      inspect(value.message);
    }
  }

  inspect(record);

  return [...new Set(names)];
}

// ------------------------------------------------------------
// File/path extraction
// ------------------------------------------------------------

function extractPaths(text) {
  if (!text) return [];

  const paths = new Set();

  // Unix paths
  const unixPaths = text.match(
    /(?:~|\/Users\/|\/home\/|\/tmp\/|\.\/|\.\.\/)[^\s"'`<>]+/g
  );

  if (unixPaths) {
    for (let p of unixPaths) {
      p = p.replace(/[),.;:]+$/, "");

      if (p.length < 250) {
        paths.add(p);
      }
    }
  }

  // Common source-file references
  const sourceFiles = text.match(
    /\b[\w./-]+\.(?:js|jsx|ts|tsx|py|java|go|rs|rb|php|json|yaml|yml|md|mdx|css|scss|html|sql|sh|swift|kt)\b/g
  );

  if (sourceFiles) {
    for (const p of sourceFiles) {
      if (p.length < 250) {
        paths.add(p);
      }
    }
  }

  return [...paths];
}

// ------------------------------------------------------------
// Topic detection
// ------------------------------------------------------------

const TOPIC_RULES = [
  ["Git / GitHub", /\b(git|github|pull request|commit|branch|merge)\b/i],
  ["Jira", /\b(jira|ticket|issue|epic|story)\b/i],
  ["Confluence", /\b(confluence)\b/i],
  ["Slack", /\b(slack)\b/i],
  ["MCP", /\b(mcp|model context protocol)\b/i],
  ["Claude Code", /\b(claude code|claude|anthropic)\b/i],
  ["React / Frontend", /\b(react|next\.js|frontend|component|css|tailwind)\b/i],
  ["Python", /\b(python|fastapi|django|flask)\b/i],
  ["Node / JavaScript", /\b(node\.?js|javascript|typescript|npm)\b/i],
  ["Database", /\b(database|postgres|mysql|mongodb|redis|neo4j|pinecone)\b/i],
  ["AWS / Cloud", /\b(aws|amazon|lambda|ecs|eks|s3|cloudfront)\b/i],
  ["Docker", /\b(docker|container|kubernetes|k8s)\b/i],
  ["Testing / QA", /\b(test|testing|qa|playwright|jest|pytest|cypress)\b/i],
  ["Architecture", /\b(architecture|architectural|microservice|service|system design)\b/i],
  ["Debugging", /\b(debug|bug|error|exception|fix|broken|failure)\b/i],
  ["Product / Planning", /\b(prd|product|requirement|roadmap|feature|spec)\b/i],
  ["Documentation", /\b(documentation|readme|docs|documentation)\b/i],
];

function detectTopics(text) {
  const topics = [];

  for (const [name, regex] of TOPIC_RULES) {
    if (regex.test(text)) {
      topics.push(name);
    }
  }

  return topics.slice(0, 6);
}

// ------------------------------------------------------------
// Parse a session
// ------------------------------------------------------------

const SYSTEM_TAG_RE =
  /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|task-notification|system-reminder|bash-input|bash-stdout|bash-stderr)>/;

// Tool calls that start a subagent ("Agent" today, "Task" in older versions).
function spawnBlocks(record) {
  const content = record.message?.content;

  if (!Array.isArray(content)) return [];

  return content.filter(
    b =>
      b &&
      b.type === "tool_use" &&
      (b.name === "Agent" || b.name === "Task") &&
      b.id
  );
}

function parseSession(file) {
  const raw = safeRead(file);

  if (!raw.trim()) {
    return null;
  }

  const lines = raw.split(/\r?\n/);

  const records = [];

  for (const line of lines) {
    if (!line.trim()) continue;

    try {
      const record = JSON.parse(line);
      records.push(record);
    } catch {
      // Claude's files can potentially contain partial/corrupt lines.
      // Ignore those rather than failing the whole dashboard.
    }
  }

  if (!records.length) {
    return null;
  }

  const messages = [];
  const tools = new Set();
  const paths = new Set();

  let firstTimestamp = null;
  let lastTimestamp = null;
  let cwd = null;
  let sessionId = null;

  for (const record of records) {
    const timestamp = getTimestamp(record);

    if (timestamp) {
      if (!firstTimestamp || timestamp < firstTimestamp) {
        firstTimestamp = timestamp;
      }

      if (!lastTimestamp || timestamp > lastTimestamp) {
        lastTimestamp = timestamp;
      }
    }

    if (!cwd) {
      cwd =
        record.cwd ||
        record.workingDirectory ||
        record.working_directory ||
        record.message?.cwd ||
        null;
    }

    if (!sessionId) {
      sessionId =
        record.sessionId ||
        record.session_id ||
        record.session?.id ||
        null;
    }

    for (const tool of extractToolNames(record)) {
      tools.add(tool);
    }

    // Injected skill/context content, not something the user typed.
    if (record.isMeta) {
      continue;
    }

    let role = getRole(record);

    // Only real conversation turns; harness/context records are skipped.
    // (e.g. "api-request-blob" records replay earlier messages with a role.)
    if (
      (role !== "user" && role !== "assistant") ||
      (record.type && record.type !== "user" && record.type !== "assistant")
    ) {
      role = null;
    }

    if (role) {
      let text = getMessageText(record);

      // Injected context (CLAUDE.md, reminders) repeats on every turn and
      // isn't something the user typed. Strip it, keep the user's own text.
      if (role === "user") {
        text = text
          .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
          .trim();
      }

      // Harness notices (slash commands, task notifications, …) show up as
      // "user" records. Show them as small system notes instead of bubbles.
      if (role === "user") {
        const tag = text.match(SYSTEM_TAG_RE);

        if (tag) {
          if (tag[1] === "local-command-caveat") continue;
          role = "system";
        } else if (/^Base directory for this skill:/.test(text)) {
          role = "system";
        }
      }

      if (text.trim()) {
        const last = messages[messages.length - 1];

        // One assistant turn is stored as several records; merge them.
        if (role === "assistant" && last && last.role === "assistant") {
          last.text += "\n\n" + text;
        } else {
          messages.push({
            role,
            timestamp,
            text,
          });
        }

        for (const p of extractPaths(text)) {
          paths.add(p);
        }
      }

      // Remember where subagents were spawned so the chat can mark the spot.
      if (role === "assistant") {
        for (const block of spawnBlocks(record)) {
          messages.push({
            role: "spawn",
            timestamp,
            toolUseId: block.id,
            text: block.input?.description || "",
          });
        }
      }
    }
  }

  // If no explicit session ID exists, derive it from the filename.
  if (!sessionId) {
    sessionId = path.basename(file, ".jsonl");
  }

  const userMessages = messages.filter(m => m.role === "user");
  const assistantMessages = messages.filter(m => m.role === "assistant");

  // A session with no conversational content probably isn't useful
  // for this dashboard.
  if (!userMessages.length && !assistantMessages.length) {
    return null;
  }

  const projectDir = path.basename(path.dirname(file));

  // Claude project directory names can encode the original path.
  // Keep the raw value because it is more reliable than trying to
  // reconstruct the path ourselves.
  const project = cwd || projectDir;

  const combinedText = messages
    .map(m => m.text)
    .join("\n");

  const topics = detectTopics(combinedText);

  const firstUserMessage =
    userMessages.length > 0
      ? userMessages[0].text
      : "";

  const recentUserMessages = userMessages.slice(-5);

  return {
    file,
    fileName: path.basename(file),
    project,
    projectDir,
    sessionId,
    firstTimestamp,
    lastTimestamp,
    messageCount: userMessages.length + assistantMessages.length,
    userMessageCount: userMessages.length,
    assistantMessageCount: assistantMessages.length,
    messages,
    recentUserMessages,
    subagents: [],
    subagentMeta: null,
    tools: [...tools],
    paths: [...paths].slice(0, 100),
    topics,
    firstUserMessage,
    fileSize: fileSize(file),
  };
}

// ------------------------------------------------------------
// Session filtering
// ------------------------------------------------------------

function looksLikeSession(session) {
  if (!session) return false;

  // Most useful sessions have at least one user message.
  return session.userMessageCount > 0;
}

// ------------------------------------------------------------
// HTML
// ------------------------------------------------------------

function renderTopicBadges(topics) {
  if (!topics.length) {
    return `<span class="muted">No topics detected</span>`;
  }

  return topics
    .map(
      topic =>
        `<span class="badge">${escapeHtml(topic)}</span>`
    )
    .join(" ");
}

function renderTools(tools) {
  if (!tools.length) {
    return `<span class="muted">None detected</span>`;
  }

  return tools
    .slice(0, 12)
    .map(tool => `<code>${escapeHtml(tool)}</code>`)
    .join(" ");
}

function renderPaths(paths) {
  if (!paths.length) {
    return `<span class="muted">None detected</span>`;
  }

  return paths
    .slice(0, 30)
    .map(
      p =>
        `<div class="path">${escapeHtml(p)}</div>`
    )
    .join("");
}

// The full conversation is embedded as JSON and only turned into HTML when
// the user opens "Show conversation", so the page stays fast to load.
function renderConversationData(key, session, spawnTargets = {}) {
  const data = session.messages.map(m => {
    const item = { r: m.role, t: m.text, ts: m.timestamp || null };

    if (m.role === "spawn") {
      item.target = spawnTargets[m.toolUseId] || null;
    }

    return item;
  });

  const json = JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  return `<script type="application/json" id="conv-${key}">${json}</script>`;
}

function renderConversationToggle(key, session, spawnTargets) {
  return `
    <details class="conversation-details" data-conv="${key}">
      <summary>
        Show conversation
        <span class="muted">(${session.messageCount} messages)</span>
      </summary>
      <div class="conversation"></div>
      ${renderConversationData(key, session, spawnTargets)}
    </details>
  `;
}

function renderSubagents(session, index) {
  if (!session.subagents.length) return "";

  return `
    <details class="subagents-details" id="subs-${index}">
      <summary>
        Subagents
        <span class="muted">(${session.subagents.length})</span>
      </summary>

      <div class="subagents">
        ${session.subagents
          .map((sub, j) => {
            const meta = sub.subagentMeta || {};
            const info = [
              meta.model,
              `${sub.messageCount} messages`,
              relativeTime(sub.firstTimestamp),
            ]
              .filter(Boolean)
              .join(" · ");

            return `
              <div class="subagent" id="sub-${index}-${j}">
                <div class="subagent-head">
                  <span class="badge agent">${escapeHtml(
                    meta.name || meta.agentType || "subagent"
                  )}</span>
                  <strong>${escapeHtml(
                    meta.description ||
                      truncate(sub.firstUserMessage, 120)
                  )}</strong>
                  <span class="muted">${escapeHtml(info)}</span>
                </div>
                ${renderConversationToggle(`${index}-s${j}`, sub)}
              </div>
            `;
          })
          .join("")}
      </div>
    </details>
  `;
}

function renderSession(session, index) {
  const isOrphanSubagent = Boolean(session.subagentMeta);

  const resumeCommand =
    `claude --resume ${session.sessionId}`;

  // Map each spawn tool call to the subagent card it created.
  const spawnTargets = {};
  session.subagents.forEach((sub, j) => {
    const id = sub.subagentMeta?.toolUseId;
    if (id) spawnTargets[id] = `${index}-${j}`;
  });

  const searchText = [
    session.project,
    session.projectDir,
    session.sessionId,
    session.firstUserMessage,
    session.topics.join(" "),
    session.paths.join(" "),
    session.subagents
      .map(s => s.subagentMeta?.description || "")
      .join(" "),
  ]
    .join(" ")
    .toLowerCase();

  return `
    <div
      class="session"
      data-search="${escapeHtml(searchText)}"
      data-project="${escapeHtml(session.project)}"
    >

      <div class="session-main">

        <div class="session-header">

          <div>
            <div class="session-number">
              SESSION ${index + 1}
              ${
                session.subagents.length
                  ? `<span class="badge agent">${session.subagents.length} subagent${session.subagents.length > 1 ? "s" : ""}</span>`
                  : ""
              }
              ${
                isOrphanSubagent
                  ? `<span class="badge agent">Subagent · parent transcript missing</span>`
                  : ""
              }
            </div>

            <h2>
              ${escapeHtml(
                truncate(
                  session.firstUserMessage ||
                    "Untitled session",
                  140
                )
              )}
            </h2>

            <div class="project">
              ${escapeHtml(session.project)}
            </div>
          </div>

          <div class="session-actions" ${isOrphanSubagent ? 'style="display:none"' : ""}>
            <button
              class="copy-button"
              onclick="copyCommand(this)"
              data-command="${escapeHtml(resumeCommand)}"
            >
              Copy Resume Command
            </button>
          </div>

        </div>

        <div class="stats">

          <div class="stat">
            <span>Last activity</span>
            <strong>${escapeHtml(
              relativeTime(session.lastTimestamp)
            )}</strong>
          </div>

          <div class="stat">
            <span>Messages</span>
            <strong>${session.messageCount}</strong>
          </div>

          <div class="stat">
            <span>Your messages</span>
            <strong>${session.userMessageCount}</strong>
          </div>

          <div class="stat">
            <span>File size</span>
            <strong>${escapeHtml(session.fileSize)}</strong>
          </div>

        </div>

        <div class="section">

          <div class="label">
            Topics
          </div>

          <div>
            ${renderTopicBadges(session.topics)}
          </div>

        </div>

        <details>

          <summary>
            Recent discussion
            <span class="muted">(last ${session.recentUserMessages.length} prompts)</span>
          </summary>

          <div class="discussion">

            ${session.recentUserMessages
              .map(
                m => `
                  <div class="user-prompt">
                    ${escapeHtml(truncate(m.text, 500))}
                  </div>
                `
              )
              .join("")}

          </div>

        </details>

        <details>

          <summary>
            Session details
          </summary>

          <div class="details-grid">

            <div>
              <div class="label">Session ID</div>
              <code>${escapeHtml(
                session.sessionId
              )}</code>
            </div>

            <div>
              <div class="label">Session file</div>
              <code>${escapeHtml(
                session.file
              )}</code>
            </div>

            <div>
              <div class="label">First activity</div>
              ${escapeHtml(
                formatDate(session.firstTimestamp)
              )}
            </div>

            <div>
              <div class="label">Last activity</div>
              ${escapeHtml(
                formatDate(session.lastTimestamp)
              )}
            </div>

          </div>

          <div class="section">

            <div class="label">
              Tools detected
            </div>

            <div class="tools">
              ${renderTools(session.tools)}
            </div>

          </div>

          <div class="section">

            <div class="label">
              Files / paths mentioned
            </div>

            <div class="paths">
              ${renderPaths(session.paths)}
            </div>

          </div>

        </details>

        ${renderConversationToggle(index, session, spawnTargets)}

        ${renderSubagents(session, index)}

        ${
          isOrphanSubagent
            ? ""
            : `<div class="resume">
          <div class="label">
            Resume this session
          </div>
          <pre>${escapeHtml(resumeCommand)}</pre>
        </div>`
        }

      </div>

    </div>
  `;
}

function generateHtml(sessions) {
  const projects = [
    ...new Set(
      sessions
        .map(s => s.project)
        .filter(Boolean)
    ),
  ].sort();

  const generatedAt = new Date().toLocaleString();

  return `<!DOCTYPE html>

<html lang="en">

<head>

<meta charset="UTF-8">

<meta
  name="viewport"
  content="width=device-width, initial-scale=1.0"
/>

<title>Claude Code Sessions</title>

<style>

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family:
    -apple-system,
    BlinkMacSystemFont,
    "Segoe UI",
    sans-serif;
  background: #f5f6f8;
  color: #202124;
}

header {
  background: #111827;
  color: white;
  padding: 28px 32px;
}

.header-inner {
  max-width: 1400px;
  margin: auto;
}

h1 {
  margin: 0 0 8px;
  font-size: 28px;
}

.subtitle {
  color: #aeb6c3;
  font-size: 14px;
}

.container {
  max-width: 1400px;
  margin: 0 auto;
  padding: 24px 32px 60px;
}

.controls {
  display: flex;
  gap: 12px;
  margin-bottom: 24px;
  flex-wrap: wrap;
}

input,
select {
  border: 1px solid #d4d8df;
  background: white;
  border-radius: 8px;
  padding: 11px 13px;
  font-size: 14px;
}

.search {
  flex: 1;
  min-width: 280px;
}

.summary {
  margin-bottom: 20px;
  color: #596273;
  font-size: 14px;
}

.session {
  background: white;
  border: 1px solid #e0e3e8;
  border-radius: 12px;
  margin-bottom: 16px;
  overflow: hidden;
}

.session-main {
  padding: 22px;
}

.session-header {
  display: flex;
  justify-content: space-between;
  gap: 20px;
}

.session-number {
  font-size: 11px;
  font-weight: 700;
  color: #6b7280;
  letter-spacing: 0.08em;
  margin-bottom: 5px;
}

h2 {
  margin: 0 0 6px;
  font-size: 18px;
  line-height: 1.4;
}

.project {
  font-family: monospace;
  color: #596273;
  font-size: 12px;
  word-break: break-all;
}

.session-actions {
  flex-shrink: 0;
}

button {
  border: 0;
  border-radius: 7px;
  padding: 9px 12px;
  cursor: pointer;
  font-weight: 600;
}

.copy-button {
  background: #111827;
  color: white;
}

.copy-button:hover {
  background: #273244;
}

.stats {
  display: grid;
  grid-template-columns:
    repeat(4, minmax(100px, 1fr));
  gap: 10px;
  margin: 20px 0;
}

.stat {
  background: #f7f8fa;
  border-radius: 8px;
  padding: 12px;
}

.stat span {
  display: block;
  color: #6b7280;
  font-size: 11px;
  margin-bottom: 5px;
}

.stat strong {
  font-size: 14px;
}

.section {
  margin-top: 18px;
}

.label {
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-size: 10px;
  font-weight: 700;
  color: #7b8493;
  margin-bottom: 7px;
}

.badge {
  display: inline-block;
  background: #eef2ff;
  color: #3949ab;
  border-radius: 999px;
  padding: 4px 9px;
  font-size: 11px;
  margin: 2px 4px 2px 0;
}

.muted {
  color: #9aa1ad;
  font-size: 12px;
}

.discussion {
  display: grid;
  gap: 6px;
}

.user-prompt {
  background: #f7f8fa;
  border-left: 3px solid #7c3aed;
  padding: 9px 12px;
  border-radius: 4px;
  font-size: 13px;
  line-height: 1.45;
}

details {
  border-top: 1px solid #edf0f3;
  margin-top: 20px;
  padding-top: 14px;
}

summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  color: #374151;
}

.details-grid {
  display: grid;
  grid-template-columns:
    repeat(2, minmax(200px, 1fr));
  gap: 18px;
  margin-top: 18px;
}

.details-grid code {
  word-break: break-all;
}

code {
  font-family:
    ui-monospace,
    SFMono-Regular,
    Menlo,
    Monaco,
    Consolas,
    monospace;
  font-size: 11px;
}

.tools {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tools code {
  background: #f1f3f5;
  padding: 4px 7px;
  border-radius: 5px;
}

.path {
  font-family: monospace;
  font-size: 11px;
  color: #596273;
  padding: 3px 0;
  word-break: break-all;
}

.resume {
  margin-top: 22px;
  background: #111827;
  border-radius: 8px;
  padding: 13px;
  color: white;
}

.resume .label {
  color: #9ca3af;
}

.resume pre {
  margin: 0;
  white-space: pre-wrap;
  font-family: monospace;
  font-size: 12px;
}

.discussion {
  margin-top: 12px;
}

/* ---------- Chat view ---------- */

.conversation {
  margin-top: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: #fafbfc;
  border: 1px solid #edf0f3;
  border-radius: 10px;
  padding: 16px;
}

.conversation:empty {
  display: none;
}

.message {
  position: relative;
  border-radius: 14px;
  padding: 10px 14px 12px;
  max-width: 80%;
  min-width: 0;
}

.message.user {
  align-self: flex-end;
  background: #ede9fe;
  border-bottom-right-radius: 4px;
}

.message.assistant {
  align-self: flex-start;
  background: white;
  border: 1px solid #e5e7eb;
  border-bottom-left-radius: 4px;
}

.message-header {
  display: flex;
  align-items: center;
  gap: 10px;
  color: #6b7280;
  font-size: 11px;
  margin-bottom: 6px;
  padding-right: 30px;
}

.message-copy {
  position: absolute;
  top: 6px;
  right: 6px;
  background: transparent;
  color: #6b7280;
  padding: 4px;
  border-radius: 6px;
  line-height: 0;
  font-weight: 400;
}

.message-copy:hover {
  background: rgba(0, 0, 0, 0.06);
  color: #111827;
}

.message-copy.copied {
  color: #059669;
}

.message-body {
  font-size: 13px;
  line-height: 1.55;
  word-break: break-word;
  max-height: 480px;
  overflow: auto;
}

.message.user .message-body {
  white-space: pre-wrap;
}

.system-note,
.spawn-note {
  align-self: center;
  max-width: 90%;
  font-size: 11px;
  color: #6b7280;
  background: #f1f3f5;
  border-radius: 999px;
  padding: 4px 12px;
  border: 0;
  margin: 0;
}

.system-note summary {
  font-weight: 500;
  font-size: 11px;
  color: #6b7280;
}

.system-note[open] {
  border-radius: 10px;
}

.system-note pre {
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 300px;
  overflow: auto;
  margin: 8px 0 4px;
  font-size: 11px;
}

.spawn-note {
  background: #ecfdf5;
  color: #065f46;
}

.spawn-note button {
  background: transparent;
  color: #047857;
  padding: 0 0 0 6px;
  text-decoration: underline;
  font-size: 11px;
}

/* ---------- Markdown ---------- */

.md > :first-child { margin-top: 0; }
.md > :last-child { margin-bottom: 0; }

.md p { margin: 0 0 8px; }

.md .md-h {
  font-weight: 700;
  margin: 14px 0 6px;
  line-height: 1.3;
}

.md .md-h1 { font-size: 17px; }
.md .md-h2 { font-size: 15px; }
.md .md-h3 { font-size: 14px; }
.md .md-h4, .md .md-h5, .md .md-h6 { font-size: 13px; }

.md ul, .md ol {
  margin: 0 0 8px;
  padding-left: 22px;
}

.md li { margin: 2px 0; }
.md li > p { margin: 0; }

.md code {
  background: #f1f3f5;
  border-radius: 4px;
  padding: 1px 5px;
  font-size: 12px;
}

.md pre.md-code {
  background: #0f172a;
  color: #e2e8f0;
  border-radius: 8px;
  padding: 10px 12px;
  overflow-x: auto;
  margin: 0 0 8px;
  position: relative;
}

.md pre.md-code code {
  background: none;
  padding: 0;
  color: inherit;
  white-space: pre;
}

.md pre.md-code[data-lang]::before {
  content: attr(data-lang);
  display: block;
  font-size: 10px;
  color: #94a3b8;
  margin-bottom: 4px;
}

.md blockquote {
  margin: 0 0 8px;
  padding: 2px 12px;
  border-left: 3px solid #d1d5db;
  color: #4b5563;
}

.md hr {
  border: 0;
  border-top: 1px solid #e5e7eb;
  margin: 12px 0;
}

.md .md-table-wrap {
  overflow-x: auto;
  margin: 0 0 8px;
}

.md table {
  border-collapse: collapse;
  font-size: 12px;
}

.md th, .md td {
  border: 1px solid #e5e7eb;
  padding: 5px 8px;
  text-align: left;
  vertical-align: top;
}

.md th { background: #f7f8fa; }

.md a { color: #4f46e5; }

/* ---------- Subagents ---------- */

.badge.agent {
  background: #ecfdf5;
  color: #047857;
  margin-left: 8px;
  letter-spacing: 0;
  font-weight: 600;
}

.subagent-head .badge.agent {
  margin-left: 0;
}

.subagents {
  display: grid;
  gap: 10px;
  margin-top: 12px;
}

.subagent {
  border: 1px solid #e5e7eb;
  border-left: 3px solid #10b981;
  border-radius: 8px;
  padding: 10px 12px;
}

.subagent.flash {
  box-shadow: 0 0 0 3px #a7f3d0;
}

.subagent-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.subagent details {
  margin-top: 8px;
  padding-top: 8px;
}

footer {
  max-width: 1400px;
  margin: 0 auto;
  padding: 0 32px 40px;
  color: #8a919c;
  font-size: 11px;
}

@media (max-width: 700px) {

  .container {
    padding: 18px;
  }

  header {
    padding: 22px 18px;
  }

  .stats {
    grid-template-columns: repeat(2, 1fr);
  }

  .details-grid {
    grid-template-columns: 1fr;
  }

  .session-header {
    flex-direction: column;
  }

  .message {
    max-width: 94%;
  }

  .conversation {
    padding: 10px;
  }

}

</style>

</head>

<body>

<header>

  <div class="header-inner">

    <h1>Claude Code Sessions</h1>

    <div class="subtitle">
      Local session history from
      <code>~/.claude/projects/</code>
      · Generated ${escapeHtml(generatedAt)}
    </div>

  </div>

</header>

<div class="container">

  <div class="controls">

    <input
      id="search"
      class="search"
      type="search"
      placeholder="Search sessions, projects, topics, prompts..."
      oninput="filterSessions()"
    />

    <select
      id="project"
      onchange="filterSessions()"
    >

      <option value="">
        All projects
      </option>

      ${projects
        .map(
          project => `
            <option value="${escapeHtml(project)}">
              ${escapeHtml(project)}
            </option>
          `
        )
        .join("")}

    </select>

  </div>

  <div class="summary">

    Showing
    <strong id="visible-count">
      ${sessions.length}
    </strong>
    of
    <strong>
      ${sessions.length}
    </strong>
    sessions.

  </div>

  <div id="sessions">

    ${sessions
      .map((session, index) =>
        renderSession(session, index)
      )
      .join("")}

  </div>

</div>

<footer>

  Generated locally by generate.js.
  No external libraries or network requests are required.

</footer>

<script>

function copyCommand(button) {

  const command = button.dataset.command;

  navigator.clipboard
    .writeText(command)
    .then(() => {

      const original =
        button.textContent;

      button.textContent = "Copied!";

      setTimeout(() => {
        button.textContent = original;
      }, 1200);

    })
    .catch(() => {

      window.prompt(
        "Copy this command:",
        command
      );

    });

}

// ---------- Copy helpers ----------

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return Promise.reject(new Error("no clipboard"));
}

const COPY_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

function copyMessage(button) {
  const text = button._raw || "";
  copyText(text)
    .then(() => {
      button.innerHTML = CHECK_ICON;
      button.classList.add("copied");
      setTimeout(() => {
        button.innerHTML = COPY_ICON;
        button.classList.remove("copied");
      }, 1200);
    })
    .catch(() => window.prompt("Copy this message:", text));
}

// ---------- Minimal markdown renderer (no external libraries) ----------

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function mdInline(src) {
  const codes = [];
  let s = src.replace(/\`([^\`\\n]+)\`/g, (m, c) => {
    codes.push(c);
    return "\\u0000" + (codes.length - 1) + "\\u0000";
  });

  s = esc(s);
  s = s.replace(
    /\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)/g,
    '<a href="$2" target="_blank" rel="noopener">$1</a>'
  );
  s = s.replace(/\\*\\*([^*]+?)\\*\\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[\\s(])__([^_]+?)__(?=[\\s).,:;!?]|$)/g, "$1<strong>$2</strong>");
  s = s.replace(/(^|[^*\\w])\\*(?!\\s)([^*\\n]+?)\\*(?![*\\w])/g, "$1<em>$2</em>");
  s = s.replace(/(^|[\\s(])_(?!\\s)([^_\\n]+?)_(?=[\\s).,:;!?]|$)/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/\\u0000(\\d+)\\u0000/g, (m, i) => "<code>" + esc(codes[i]) + "</code>");
  return s;
}

const MD_FENCE = /^\\s*(\`{3,}|~{3,})\\s*([\\w+#.-]*)/;
const MD_HEADING = /^\\s{0,3}(#{1,6})\\s+(.*?)\\s*#*\\s*$/;
const MD_HR = /^\\s{0,3}([-*_])(\\s*\\1){2,}\\s*$/;
const MD_QUOTE = /^\\s{0,3}>\\s?(.*)$/;
const MD_LIST = /^(\\s*)([-*+]|\\d+[.)])\\s+(.*)$/;
const MD_TABLE_SEP = /^\\s*\\|?\\s*:?-{2,}:?\\s*(\\|\\s*:?-{2,}:?\\s*)*\\|?\\s*$/;

function mdSplitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map(c => c.trim());
}

function mdIsBlockStart(lines, i) {
  const l = lines[i];
  return (
    MD_FENCE.test(l) ||
    MD_HEADING.test(l) ||
    MD_HR.test(l) ||
    MD_QUOTE.test(l) ||
    MD_LIST.test(l) ||
    (l.includes("|") && i + 1 < lines.length && MD_TABLE_SEP.test(lines[i + 1]))
  );
}

function md(src) {
  const lines = String(src)
    .replace(/\\r\\n?/g, "\\n")
    .replace(/\\t/g, "    ")
    .split("\\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { i++; continue; }

    // Fenced code block
    const fence = line.match(MD_FENCE);
    if (fence) {
      const mark = fence[1];
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(mark)) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      out.push(
        '<pre class="md-code"' +
          (fence[2] ? ' data-lang="' + esc(fence[2]) + '"' : "") +
          "><code>" + esc(buf.join("\\n")) + "</code></pre>"
      );
      continue;
    }

    const h = line.match(MD_HEADING);
    if (h) {
      const level = h[1].length;
      out.push('<div class="md-h md-h' + level + '">' + mdInline(h[2]) + "</div>");
      i++;
      continue;
    }

    if (MD_HR.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }

    if (MD_QUOTE.test(line)) {
      const buf = [];
      while (i < lines.length && MD_QUOTE.test(lines[i])) {
        buf.push(lines[i].match(MD_QUOTE)[1]);
        i++;
      }
      out.push("<blockquote>" + md(buf.join("\\n")) + "</blockquote>");
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && MD_TABLE_SEP.test(lines[i + 1])) {
      const head = mdSplitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(mdSplitRow(lines[i]));
        i++;
      }
      out.push(
        '<div class="md-table-wrap"><table><thead><tr>' +
          head.map(c => "<th>" + mdInline(c) + "</th>").join("") +
          "</tr></thead><tbody>" +
          rows
            .map(r => "<tr>" + r.map(c => "<td>" + mdInline(c) + "</td>").join("") + "</tr>")
            .join("") +
          "</tbody></table></div>"
      );
      continue;
    }

    // List (nested lists handled by rendering each item's body recursively)
    const first = line.match(MD_LIST);
    if (first) {
      const base = first[1].length;
      const ordered = /\\d/.test(first[2]);
      const start = ordered ? parseInt(first[2], 10) : 1;
      const items = [];
      let cur = null;

      while (i < lines.length) {
        const l = lines[i];
        const m = l.match(MD_LIST);
        const indent = l.length - l.trimStart().length;

        if (m && m[1].length <= base + 1) {
          cur = { indent: m[1].length + m[2].length + 1, lines: [m[3]] };
          items.push(cur);
          i++;
          continue;
        }

        if (!l.trim()) {
          let j = i + 1;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j >= lines.length) break;
          const nextIndent = lines[j].length - lines[j].trimStart().length;
          const nm = lines[j].match(MD_LIST);
          if (nextIndent > base || (nm && nm[1].length <= base + 1)) {
            cur.lines.push("");
            i++;
            continue;
          }
          break;
        }

        if (indent > base) {
          cur.lines.push(l.slice(Math.min(indent, cur.indent)));
          i++;
          continue;
        }

        // Lazy continuation of the item's first paragraph
        if (!mdIsBlockStart(lines, i) && lines[i - 1] && lines[i - 1].trim()) {
          cur.lines.push(l.trim());
          i++;
          continue;
        }

        break;
      }

      const tag = ordered ? "ol" : "ul";
      out.push(
        "<" + tag + (ordered && start !== 1 ? ' start="' + start + '"' : "") + ">" +
          items
            .map(it => {
              let body = md(it.lines.join("\\n"));
              const single = body.match(/^<p>([\\s\\S]*?)<\\/p>$/);
              if (single && !single[1].includes("<p>")) body = single[1];
              return "<li>" + body + "</li>";
            })
            .join("") +
          "</" + tag + ">"
      );
      continue;
    }

    // Paragraph
    const buf = [];
    while (i < lines.length && lines[i].trim() && !(buf.length && mdIsBlockStart(lines, i))) {
      buf.push(lines[i].trim());
      i++;
    }
    out.push("<p>" + buf.map(mdInline).join("<br>") + "</p>");
  }

  return out.join("");
}

// ---------- Conversation rendering ----------

function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function systemLabel(text) {
  const skill = text.match(/^Base directory for this skill:\\s*(\\S+)/);
  if (skill) return "Skill loaded: " + skill[1].split("/").pop();
  const tag = (text.match(/^\\s*<([a-z-]+)>/) || [])[1] || "system";
  if (tag === "command-name" || tag === "command-message") {
    const name = (text.match(/<command-name>([^<]*)<\\/command-name>/) || [])[1];
    return "Command " + (name || "").trim();
  }
  if (tag === "task-notification") {
    const summary = (text.match(/<summary>([\\s\\S]*?)<\\/summary>/) || [])[1];
    return "Task notification" + (summary ? ": " + summary.trim().slice(0, 140) : "");
  }
  if (tag.startsWith("local-command")) return "Command output";
  if (tag.startsWith("bash")) return "Shell";
  return tag.replace(/-/g, " ");
}

function buildMessage(m) {
  if (m.r === "system") {
    const d = document.createElement("details");
    d.className = "system-note";
    d.innerHTML =
      "<summary>" + esc(systemLabel(m.t)) + "</summary><pre>" + esc(m.t) + "</pre>";
    return d;
  }

  if (m.r === "spawn") {
    const div = document.createElement("div");
    div.className = "spawn-note";
    div.innerHTML = "&#8627; Spawned subagent: " + esc(m.t || "(no description)");
    if (m.target) {
      const b = document.createElement("button");
      b.textContent = "View";
      b.onclick = () => openSubagent(m.target);
      div.appendChild(b);
    }
    return div;
  }

  const wrap = document.createElement("div");
  wrap.className = "message " + (m.r === "user" ? "user" : "assistant");

  const header = document.createElement("div");
  header.className = "message-header";
  header.innerHTML =
    "<strong>" + (m.r === "user" ? "You" : "Claude") + "</strong><span>" + esc(fmtTime(m.ts)) + "</span>";

  const copy = document.createElement("button");
  copy.className = "message-copy";
  copy.title = "Copy message";
  copy.innerHTML = COPY_ICON;
  copy._raw = m.t;
  copy.onclick = () => copyMessage(copy);

  const body = document.createElement("div");
  body.className = "message-body";

  if (m.r === "user") {
    body.textContent = m.t;
  } else {
    body.classList.add("md");
    try {
      body.innerHTML = md(m.t);
    } catch (e) {
      body.textContent = m.t;
      body.style.whiteSpace = "pre-wrap";
    }
  }

  wrap.append(header, copy, body);
  return wrap;
}

function renderConversation(details) {
  if (details.dataset.rendered) return;
  details.dataset.rendered = "1";

  const key = details.dataset.conv;
  const data = JSON.parse(document.getElementById("conv-" + key).textContent);
  const container = details.querySelector(".conversation");
  const frag = document.createDocumentFragment();

  for (const m of data) frag.appendChild(buildMessage(m));
  container.appendChild(frag);
}

function openSubagent(target) {
  const [sessionIndex] = target.split("-");
  const list = document.getElementById("subs-" + sessionIndex);
  const card = document.getElementById("sub-" + target);
  if (!list || !card) return;
  list.open = true;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.add("flash");
  setTimeout(() => card.classList.remove("flash"), 1500);
}

// "toggle" doesn't bubble, so listen in the capture phase.
document.addEventListener(
  "toggle",
  e => {
    const d = e.target;
    if (d.matches && d.matches("details[data-conv]") && d.open) {
      renderConversation(d);
    }
  },
  true
);

function filterSessions() {

  const search =
    document
      .getElementById("search")
      .value
      .toLowerCase()
      .trim();

  const project =
    document
      .getElementById("project")
      .value;

  const sessions =
    document.querySelectorAll(".session");

  let visible = 0;

  sessions.forEach(session => {

    const text =
      session.dataset.search || "";

    const sessionProject =
      session.dataset.project || "";

    const matchesSearch =
      !search ||
      text.includes(search);

    const matchesProject =
      !project ||
      sessionProject === project;

    const show =
      matchesSearch &&
      matchesProject;

    session.style.display =
      show ? "" : "none";

    if (show) {
      visible++;
    }

  });

  document.getElementById(
    "visible-count"
  ).textContent = visible;

}

</script>

</body>

</html>`;
}

// ------------------------------------------------------------
// Main
// ------------------------------------------------------------

console.log("");
console.log("Claude Code Session Dashboard");
console.log("=============================");
console.log("");

console.log(
  `Scanning: ${CLAUDE_PROJECTS}`
);

if (!fs.existsSync(CLAUDE_PROJECTS)) {

  console.error("");
  console.error(
    "ERROR: Claude projects directory does not exist:"
  );
  console.error(CLAUDE_PROJECTS);
  console.error("");

  process.exit(1);
}

const files = walk(CLAUDE_PROJECTS);

console.log(
  `Found ${files.length} JSONL files.`
);

const sessions = [];

// Subagent transcripts live at <project>/<parentSessionId>/subagents/agent-*.jsonl
// and carry the parent's sessionId, so group them under the parent instead of
// listing them as separate (confusingly identical) sessions.
const isSubagentFile = file =>
  path.basename(path.dirname(file)) === "subagents";

const sessionsByFile = new Map();
const subagents = [];

for (const file of files) {

  try {

    const session =
      parseSession(file);

    if (!looksLikeSession(session)) {
      continue;
    }

    if (isSubagentFile(file)) {
      let meta = {};
      try {
        meta = JSON.parse(
          safeRead(file.replace(/\.jsonl$/, ".meta.json")) || "{}"
        );
      } catch {}
      session.subagentMeta = meta;
      subagents.push(session);
    } else {
      sessions.push(session);
      sessionsByFile.set(file.replace(/\.jsonl$/, ""), session);
    }

  } catch (error) {

    console.warn(
      `Could not parse ${file}: ${error.message}`
    );

  }

}

for (const sub of subagents) {
  const parentKey = path.dirname(path.dirname(sub.file));
  const parent = sessionsByFile.get(parentKey);

  if (parent) {
    parent.subagents.push(sub);
  } else {
    // Parent transcript is gone; still show it, clearly marked.
    sessions.push(sub);
  }
}

for (const session of sessions) {
  session.subagents.sort((a, b) =>
    String(a.firstTimestamp || "").localeCompare(
      String(b.firstTimestamp || "")
    )
  );
}

// Newest first.
sessions.sort((a, b) => {

  const aTime =
    a.lastTimestamp
      ? new Date(a.lastTimestamp).getTime()
      : 0;

  const bTime =
    b.lastTimestamp
      ? new Date(b.lastTimestamp).getTime()
      : 0;

  return bTime - aTime;

});

console.log(
  `Found ${sessions.length} conversation sessions.`
);

const html =
  generateHtml(sessions);

fs.writeFileSync(
  OUTPUT,
  html,
  "utf8"
);

console.log("");
console.log(`Generated: ${OUTPUT}`);
console.log("");
console.log("Open it with:");
console.log(`open "${OUTPUT}"`);
console.log("");
