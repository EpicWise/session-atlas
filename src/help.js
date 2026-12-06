// "?" explanations for each dashboard card. Graph numbers come from graph.js so
// the text can't drift from the code that computes them.

const { KIND_WEIGHT, LINK_THRESHOLD, SPAWN_WEIGHT, RESOLUTION } = require("./graph");

const li = items => `<ul class="m-0 pl-4 list-disc flex flex-col gap-1">${items.map(i => `<li>${i}</li>`).join("")}</ul>`;
const h = t => `<span class="block text-[11px] font-mono tracking-[0.06em] text-muted mt-1">${t}</span>`;

const HELP = {
  quadrant: {
    title: "Effort vs. outcome",
    body: `
      <p class="m-0">Each dot is a session active in the last 30 days. It shows how much a session cost next to how much it produced.</p>
      ${h("HOW IT'S COMPUTED")}
      ${li([
        "<b>Across (effort):</b> tokens used by the session and all its subagents (input + cache writes + output; cache reads aren't counted). Log scale.",
        "<b>Up (outcome):</b> files edited + 3 × commits + 5 × PRs. Files come from Edit/Write calls, commits from <code>git commit</code> runs, PRs from the PR links Claude Code records. Log scale.",
        "The dashed lines are the medians, which split the chart into four quadrants.",
        "<b>Trap</b> (Crail): at least 2× the median tokens with a below-median outcome.",
        "Dot size = number of subagents. Dark = part of an idea, grey = standalone.",
      ])}
      ${h("EXPLORING")}
      <p class="m-0">Hover a dot for its numbers, click to read it. Drag a box to zoom into an area, pinch (or ⌘-scroll) to zoom around the pointer, and double-click or Reset to see everything again.</p>
      ${h("KEEP IN MIND")}
      <p class="m-0">It counts output, not quality. Research and planning sessions score low here by design.</p>`,
  },
  resume: {
    title: "Resume these",
    body: `
      <p class="m-0">Unfinished sessions from the last 14 days, ranked by how much they need you and how recent they are.</p>
      ${h("SIGNALS (WEIGHT)")}
      ${li([
        "<b>Open decisions (3):</b> an open row in a decision log mentions a ticket this session mentions.",
        "<b>Stopped mid-task (2.5):</b> your message was the last thing in the session.",
        "<b>Waiting on you (2.5):</b> Claude's last reply ends with a question.",
        "<b>Uncommitted edits (2):</b> files were edited but nothing was committed.",
        "<b>Heavy, nothing shipped (1.5):</b> over 3M tokens with no commit or PR.",
        "<b>PR open (1):</b> a PR was opened and no merge was seen.",
      ])}
      ${h("SCORE")}
      <p class="m-0">Sum of the weights × e<sup>−days since last activity / 4</sup>, so a session's score halves about every 3 days. Sessions with fewer than 2 prompts are skipped. The top 4 are shown.</p>
      <p class="m-0"><b>Copy resume</b> copies <code>cd &lt;folder&gt; &amp;&amp; claude --resume &lt;id&gt;</code>.</p>`,
  },
  pipeline: {
    title: "Idea pipeline",
    body: `
      <p class="m-0">An idea is a group of sessions that worked on the same thing, found by the knowledge graph (see "How the graph is built" on the Idea graph). Only groups of 2 or more sessions count as ideas.</p>
      ${h("NAME")}
      <p class="m-0">The title of the most connected session in the group.</p>
      ${h("STAGE")}
      ${li([
        "<b>Shipped:</b> no activity for 10+ days, and a PR was opened or a merge was seen.",
        "<b>Cooling:</b> no activity for 10+ days and nothing shipped.",
        "<b>In review:</b> a PR was opened in the last 7 days.",
        "<b>Building:</b> commits or file edits in the last 7 days.",
        "<b>Exploring:</b> recent sessions, but only talk: no edits, commits or PRs.",
      ])}
      ${h("KEEP IN MIND")}
      <p class="m-0">Merge status isn't read from GitHub yet, so "Shipped" means a PR existed, not that it landed.</p>`,
  },
  decisions: {
    title: "Decision log",
    body: `
      <p class="m-0">Decisions you or your agents wrote down, so they don't get lost between sessions.</p>
      ${h("WHERE THEY COME FROM")}
      ${li([
        "Any <code>*decisions*.tsv</code> file in the folder a session ran in, or at the root of its repo (subfolders aren't searched).",
        "The header needs a <code>decision</code> column. <code>ts</code>, <code>why</code> and <code>result</code> are used when present.",
        "A row whose <code>result</code> is exactly <code>open</code> is shown as Open. The latest 4 open rows are shown, or the latest 4 rows if none are open.",
        "Ticket IDs in a decision (like PROJ-123) link it to sessions and ideas that mention the same ticket.",
      ])}
      ${h("NOT YET")}
      <p class="m-0">Decisions aren't pulled out of transcripts automatically yet. That's planned, with an approve step.</p>`,
  },
  graph: {
    title: "How the graph is built",
    body: `
      ${h("NODES")}
      ${li([
        "<b>Sessions:</b> each Claude Code conversation, with its subagents folded in.",
        "<b>Tickets:</b> IDs like PROJ-123 found in your prompts and Claude's replies (context Claude Code injects is stripped first).",
        "<b>Branches:</b> git branches the session ran on, excluding main/master/develop.",
        "<b>Files:</b> files edited, with worktree copies mapped back to one path in the main repo.",
        "<b>PRs:</b> PR links Claude Code recorded.",
        "<b>Words:</b> distinctive words from the session title and first prompt.",
      ])}
      ${h("LINKING SESSIONS")}
      ${li([
        `Every thing two sessions share adds to their link: weight × rarity, where rarity = ln(sessions ÷ sessions that share it). Weights: PR ${KIND_WEIGHT.pr}, ticket ${KIND_WEIGHT.ticket}, file ${KIND_WEIGHT.file}, branch ${KIND_WEIGHT.branch}, word ${KIND_WEIGHT.term}.`,
        "<b>Noise filter:</b> things in only one session, or in too many (tickets over 10% of sessions, files over 8%, words over 6%, branches over 5%), are ignored.",
        `A session that starts with "Background (from the session that started this one)" gets a +${SPAWN_WEIGHT} link to the heaviest session in the same repo that was running when it started.`,
        `Links weaker than ${LINK_THRESHOLD} are dropped.`,
      ])}
      ${h("FINDING IDEAS")}
      ${li([
        `Louvain community detection (resolution ${RESOLUTION}, fixed seed) groups strongly linked sessions. Groups of 2+ become ideas.`,
        "<b>Related ideas</b> are the ideas with the strongest total links to this one.",
        "This view shows the latest 18 sessions around the idea and the 10 things they share most. Click a session to inspect it, or a box to see which sessions it links.",
      ])}`,
  },
};

const helpButton = key => `
  <div class="relative shrink-0" data-help>
    <button type="button" data-help-toggle aria-expanded="false" aria-controls="help-${key}" aria-label="How ${HELP[key].title} works"
      class="w-7 h-7 rounded-full border border-line bg-white text-muted text-[13px] font-semibold flex items-center justify-center hover:border-crail hover:text-crail aria-expanded:bg-ink aria-expanded:text-white aria-expanded:border-ink">?</button>
    <div id="help-${key}" role="dialog" aria-label="${HELP[key].title}" class="hidden absolute right-0 top-9 z-30 w-[min(380px,85vw)] card shadow-[0_12px_32px_rgba(35,33,30,0.14)] p-4 flex-col gap-2 text-[13px] leading-relaxed text-ink-soft">
      <span class="text-sm font-semibold text-ink">${HELP[key].title}</span>
      ${HELP[key].body}
    </div>
  </div>`;

module.exports = { helpButton };
