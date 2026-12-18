import { describe, expect, it, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import React from "react";

import { ErrorBoundary } from "../src/components/ErrorBoundary";
import { applySkinTone, findComposerAutocomplete, getRecentEmojis, recordRecentEmoji } from "../src/lib/emojiHelper";
import { searchGifs } from "../src/lib/gifSearch";

describe("Q04 + U01: ErrorBoundary with Testing Library", () => {
  it("renders fallback on throw and recovers when retry is clicked", () => {
    let shouldThrow = true;
    function FlakyChat() {
      if (shouldThrow) throw new Error("Deliberate chat render failure");
      return <div>Chat recovered!</div>;
    }
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByRole, getByText } = render(
      <ErrorBoundary title="Chat crashed">
        <FlakyChat />
      </ErrorBoundary>,
    );
    expect(getByRole("alert").textContent).toContain("Chat crashed");
    shouldThrow = false;
    fireEvent.click(getByText("Try again"));
    expect(getByText("Chat recovered!")).toBeTruthy();
    spy.mockRestore();
  });
});

describe("C01: Emoji recents, skin tones, keyboard autocomplete & GIF search", () => {
  it("applies skin tones, records recents, and completes :emoji: and #channel", () => {
    expect(applySkinTone("👍", "\u{1F3FD}")).toBe("👍\u{1F3FD}");
    recordRecentEmoji("🔥");
    expect(getRecentEmojis()[0]).toBe("🔥");

    const em = findComposerAutocomplete(
      "hello :fir",
      10,
      [{ shortcode: "fire", value: "🔥" }],
      [{ id: "c1", name: "general" }],
    );
    expect(em?.kind).toBe("emoji");
    expect(em?.items[0]?.insert).toBe("🔥");

    const ch = findComposerAutocomplete(
      "see #gen",
      8,
      [{ shortcode: "fire", value: "🔥" }],
      [{ id: "c1", name: "general" }],
    );
    expect(ch?.kind).toBe("channel");
    expect(ch?.items[0]?.insert).toBe("<#c1>");
  });

  it("handles GIF search results and service errors gracefully", async () => {
    const ok = await searchGifs(
      "tenor",
      "test-key",
      "cat",
      async () =>
        new Response(
          JSON.stringify({
            results: [{ id: "g1", title: "Cat", media_formats: { gif: { url: "https://media.tenor.com/cat.gif" } } }],
          }),
          { status: 200 },
        ),
    );
    expect(ok.ok).toBe(true);
    expect(ok.items[0]?.url).toBe("https://media.tenor.com/cat.gif");

    const err = await searchGifs("giphy", "test-key", "cat", async () => new Response("rate limited", { status: 429 }));
    expect(err.ok).toBe(false);
    expect(err.error).toContain("429");
  });
});
