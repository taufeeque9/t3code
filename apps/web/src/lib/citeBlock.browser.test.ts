import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { assistantBlockAt, nextAssistantBlock } from "./citeBlock";

const ids = {
  version: 1 as const,
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("reply"),
};

function mountReply(html: string) {
  const viewport = document.createElement("div");
  viewport.dataset.assistantCitationViewport = "true";
  viewport.innerHTML = `<div data-assistant-citation-source="reply" data-assistant-citation-environment="environment" data-assistant-citation-thread="thread">${html}</div><p id="outside">Outside</p>`;
  document.body.append(viewport);
  return { viewport, [Symbol.dispose]: () => viewport.remove() };
}

const REPLY = `
<h2>Plan</h2>
<p id="intro">Two <strong id="bold">open</strong> points, see <a id="link" href="#x"><em id="in-link">notes</em></a>.</p>
<ul>
  <li id="outer">First point
    <ul><li id="inner">Nested detail</li></ul>
  </li>
  <li><p>Loose one</p><p id="loose-two">Loose two</p></li>
</ul>
<p data-markdown-alert-label="">Warning</p>
<div style="display: none"><p>Folded away</p></div>
<table><thead><tr><th>Name</th><th>State</th></tr></thead>
<tbody><tr><td>cache</td><td id="cell">cold</td></tr></tbody></table>
<div><button id="copy">Copy</button><pre><code id="code">let x = 1;
let y = 2;</code></pre></div>
<p>${"long ".repeat(2000)}</p>
<p>Last words</p>`;

it("finds the innermost block under a click and leaves controls alone", () => {
  using reply = mountReply(REPLY);
  const textAt = (id: string) =>
    assistantBlockAt(reply.viewport, document.getElementById(id)!)?.selector.text ?? null;

  expect(textAt("bold")).toBe("Two open points, see notes.");
  expect(textAt("outer")).toBe("First point");
  expect(textAt("inner")).toBe("Nested detail");
  expect(textAt("loose-two")).toBe("Loose two");
  expect(textAt("cell")).toBe("cache\ncold");
  expect(textAt("code")).toBe("let x = 1;\nlet y = 2;");
  expect(textAt("in-link")).toBeNull();
  expect(textAt("copy")).toBeNull();
  expect(textAt("outside")).toBeNull();
});

it("steps through a reply's citable blocks once each, in document order", () => {
  using reply = mountReply(REPLY);
  const seen: string[] = [];
  let block = assistantBlockAt(reply.viewport, reply.viewport.querySelector("h2")!);
  while (block && seen.length < 20) {
    seen.push(block.selector.text);
    block = nextAssistantBlock(document, { ...ids, ...block.selector })?.block ?? null;
  }
  expect(seen).toEqual([
    "Plan",
    "Two open points, see notes.",
    "First point",
    "Nested detail",
    "Loose one",
    "Loose two",
    "Name\nState",
    "cache\ncold",
    "let x = 1;\nlet y = 2;",
    "Last words",
  ]);

  // From a phrase inside a block, the next one is the block after it.
  const phrase = { text: "open", start: 9, end: 13, prefix: "Plan Two ", suffix: " points" };
  expect(nextAssistantBlock(document, { ...ids, ...phrase })?.block.selector.text).toBe(
    "First point",
  );
});

it("steps from a code block to the task after it", () => {
  using reply = mountReply(`<pre><code>run it\n</code></pre>
<ul><li id="task"><input type="checkbox"> beta</li><li><input type="checkbox"> gamma</li></ul>`);
  const code = assistantBlockAt(reply.viewport, reply.viewport.querySelector("code")!)!;
  const next = nextAssistantBlock(document, { ...ids, ...code.selector });
  expect(next?.block.selector.text.trim()).toBe("beta");
});

it("steps from the clicked copy of a passage that the reply repeats", () => {
  const passage = `<p>${"before ".repeat(8)}</p><p class="ok">OK</p><p>${"after ".repeat(8)}</p>`;
  using reply = mountReply(passage + passage);
  const block = assistantBlockAt(reply.viewport, reply.viewport.querySelector(".ok")!)!;
  const citation = { ...ids, ...block.selector };
  expect(nextAssistantBlock(document, citation)).toBeNull();
  const anchor = { ...block, viewport: reply.viewport };
  expect(nextAssistantBlock(document, citation, anchor)?.block.selector.text.trim()).toBe(
    "after ".repeat(8).trim(),
  );
});

it("cites a whole table row whose cell holds a list", () => {
  using reply = mountReply(
    `<table><tbody><tr><td>Label</td><td><ul><li>item</li></ul></td><td id="last">After</td></tr></tbody></table>`,
  );
  const row = assistantBlockAt(reply.viewport, document.getElementById("last")!);
  expect(row?.selector.text).toBe("Label\nitem\nAfter");
});
