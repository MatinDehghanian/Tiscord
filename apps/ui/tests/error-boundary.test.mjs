import { test, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  appType: "custom",
});
after(() => vite.close());

const { ErrorBoundary } = await vite.ssrLoadModule("/src/components/ErrorBoundary.tsx");

test("ErrorBoundary catches render errors, displays readable fallback, and recovers on retry", () => {
  let resetCalls = 0;
  const props = {
    title: "Unable to display chat",
    description: "An unexpected error occurred while rendering this channel.",
    resetKey: "channel:general",
    onReset: () => {
      resetCalls += 1;
    },
    children: React.createElement("div", { className: "chat-ok" }, "Recovered chat view"),
  };

  const boundary = new ErrorBoundary(props);
  boundary.setState = (updater) => {
    const patch = typeof updater === "function" ? updater(boundary.state, boundary.props) : updater;
    boundary.state = { ...boundary.state, ...patch };
  };

  // Simulate deliberate render throw in chat view
  const derived = ErrorBoundary.getDerivedStateFromError(new Error("Simulated ChatView crash"));
  boundary.state = { ...boundary.state, ...derived };

  const fallbackHtml = renderToStaticMarkup(boundary.render());
  assert.match(fallbackHtml, /role="alert"/);
  assert.match(fallbackHtml, /Unable to display chat/);
  assert.match(fallbackHtml, /Simulated ChatView crash/);
  assert.match(fallbackHtml, /Try again/);

  // Simulate user clicking "Try again" after error condition is cleared
  boundary.handleRetry();
  assert.equal(resetCalls, 1);
  assert.equal(boundary.state.error, null);
  assert.equal(boundary.state.retryCount, 1);

  const recoveredHtml = renderToStaticMarkup(boundary.render());
  assert.match(recoveredHtml, /Recovered chat view/);
  assert.doesNotMatch(recoveredHtml, /role="alert"/);
});

test("ErrorBoundary automatically resets when resetKey changes (e.g. switching channel)", () => {
  const boundary = new ErrorBoundary({
    resetKey: "channel:1",
    children: React.createElement("span", null, "Channel 2"),
  });
  boundary.setState = (updater) => {
    const patch = typeof updater === "function" ? updater(boundary.state, boundary.props) : updater;
    boundary.state = { ...boundary.state, ...patch };
  };

  boundary.state = { ...boundary.state, ...ErrorBoundary.getDerivedStateFromError(new Error("boom")) };
  assert.ok(boundary.state.error);

  const prevProps = boundary.props;
  boundary.props = { ...boundary.props, resetKey: "channel:2" };
  boundary.componentDidUpdate(prevProps);

  assert.equal(boundary.state.error, null);
  const html = renderToStaticMarkup(boundary.render());
  assert.match(html, /Channel 2/);
});
