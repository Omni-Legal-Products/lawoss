import { expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { MessageList } from "../src/components/chat/message-list";
import { MessageListProvider } from "../src/components/chat/message-list-provider";
import * as message from "../src/components/ui/message";
import type { ThreadStatus } from "../src/lib/messages";

const turn = (id: string, role: "user" | "assistant"): UIMessage => ({
  id, role, parts: [{ type: "text", text: id }],
});

function render(status: ThreadStatus, latest = turn("latest", "assistant")) {
  const calls: [string, boolean][] = [];
  const content = spyOn(message, "MessageContent").mockImplementation(({ children, markdown, isStreaming }) => {
    if (markdown) calls.push([String(children), Boolean(isStreaming)]);
    return <div>{children}</div>;
  });
  const noop = () => {};
  try {
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}><MemoryRouter>
        <MessageListProvider workspaceId="test" sessionId="session" showThinking developerMode={false}
          displaySuggestions={false} providerConnectedCount={0} dispatchAction={noop} setPrompt={noop}
          onRevertToUserMessage={noop} onForkAtMessage={noop} onEditUserMessage={noop}>
          <MessageList status={status} messages={[
            turn("first", "user"), turn("completed", "assistant"),
            turn("second", "user"), latest,
          ]} />
        </MessageListProvider>
      </MemoryRouter></QueryClientProvider>,
    );
    return calls;
  } finally {
    content.mockRestore();
  }
}

test.each(["streaming", "retrying", "ready", "submitted"] satisfies ThreadStatus[])(
  "only the live answer defers Markdown highlighting while the thread is %s",
  status => {
    expect(render(status)).toEqual([["completed", false], ["latest", status === "streaming" || status === "retrying"]]);
  },
);

test("an earlier text block inside a live answer remains eligible for highlighting", () => {
  const answer = turn("latest", "assistant");
  answer.parts.unshift({ type: "text", text: "earlier" }, { type: "reasoning", text: "analysis" });
  expect(render("streaming", answer)).toEqual([
    ["completed", false], ["earlier", false], ["analysis", false], ["latest", true],
  ]);
});
