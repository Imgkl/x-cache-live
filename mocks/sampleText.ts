/** What the made-up posts are about: per folder, how many there are and the things they show. Nothing here is a real post. */
export type Topic = { n: number; things: string[]; link?: string };

export const TOPICS: Record<string, Topic> = {
  "flutter-dart": { n: 100, link: "https://pub.dev/packages/sample_", things: [
    "a Flutter bottom sheet that follows your finger", "a Flutter page transition driven by one AnimationController", "a pub.dev package for sliver headers",
    "Riverpod providers explained with a coffee shop", "extension types in Dart 3", "a Flutter widget that draws a heatmap with CustomPaint", "golden tests for every Flutter screen",
    "sealed classes and pattern matching in Dart", "a Flutter animation built from three springs", "bloc against signals for state management", "why Impeller fixed the jank in my Flutter list",
    "a Flutter date picker with haptics", "running Dart isolates without the pain", "a clean architecture folder layout for Flutter", "a Flutter chart package with zero dependencies"] },
  "swiftui-ios": { n: 58, link: "https://example.com/swiftui/", things: [
    "a SwiftUI card stack with matchedGeometryEffect", "the .glassEffect API in three lines of SwiftUI", "a Swift package for haptic patterns", "Xcode breakpoints that log instead of stopping",
    "a SwiftUI onboarding flow for an iOS app", "getting through App Store review on the first try", "a SwiftUI scroll transition", "UIKit inside SwiftUI without the leaks", "a Liquid Glass tab bar in SwiftUI", "typed throws in Swift"] },
  "ui-design-inspo": { n: 40, link: "https://example.com/gallery/", things: [
    "a settings screen that finally breathes", "a Figma file with 40 empty states", "a banking dashboard in one accent colour", "a mobile app design for slow mornings", "a design system documented in Figma",
    "a checkout screen with one field per step", "a gallery of onboarding screens", "spacing rules for dense UI", "a calendar UI with no grid lines"] },
  "media-visual": { n: 38, link: "https://example.com/photos/", things: [
    "a foggy harbour shot on expired film", "a film still with one red umbrella", "photographs of empty train stations", "an ink illustration of a lighthouse", "a night market in the rain", "portraits lit by a single candle",
    "a painted poster for a film that never existed", "long exposures of ferris wheels", "a series on old cinema fronts"] },
  "claude-code": { n: 36, link: "https://github.com/x-cache-sample/", things: [
    "a CLAUDE.md that stays under a page", "Claude Code hooks that run the tests first", "a Claude Code subagent for reviews", "slash commands I use in Claude Code every day", "a Claude Code plugin for release notes",
    "letting Claude Code plan before it writes", "a status line for Claude Code", "Claude Code on a small server over ssh"] },
  "indie-tools-apps": { n: 36, link: "https://example.com/app/", things: [
    "a menu bar app that hides your notifications", "a Chrome extension for reading later", "a tiny invoicing app for freelancers", "a macOS app that renames screenshots", "a habit tracker with no streaks",
    "a website that turns receipts into a budget", "a browser extension that mutes autoplay", "a packing list app I built for my family"] },
  "ai-agents": { n: 36, link: "https://github.com/x-cache-sample/", things: [
    "an MCP server for your calendar", "Codex running a migration overnight", "Cursor rules for a big monorepo", "agent skills that load only when needed", "a multi-agent setup that argues with itself", "a small LLM gateway with retries",
    "prompts that make coding agents ask first", "an agent skill for writing changelogs"] },
  "color-palettes": { n: 30, link: "https://example.com/palettes/", things: [
    "a palette from a rainy afternoon", "a palette of six dusty blues", "a colour system with twelve steps", "gradients that survive dark mode", "a palette from a bowl of oranges", "a mesh gradient in four colours", "a palette for quiet dashboards"] },
  "fonts-type": { n: 30, link: "https://example.com/type/", things: [
    "a free variable font with soft corners", "a serif typeface for long reading", "ten font pairings that work", "a mono font with real italics", "kerning by eye in five steps", "a typeface drawn from old street signs", "line height settings for body fonts"] },
  "web-frontend": { n: 28, link: "https://example.com/web/", things: [
    "a CSS grid trick for ragged cards", "a React hook for keyboard shortcuts", "shadcn tables with sticky columns", "Tailwind settings I copy everywhere", "a landing page with no JavaScript", "view transitions in plain CSS", "a Next.js portfolio in one file"] },
  "open-source": { n: 26, link: "https://github.com/x-cache-sample/", things: [
    "an open-source photo library you can host", "a terminal file manager written in Rust", "an open sourced React component kit", "a GitHub repo full of tiny Go servers", "an open-source font editor", "an open source clone of a whiteboard", "a Flutter app with its whole repo open"] },
  "dev-tips": { n: 26, link: "https://example.com/tips/", things: [
    "a Ghostty config with sane defaults", "five git aliases worth keeping", "tmux sessions that survive a reboot", "reading a stack trace from the bottom", "a zsh prompt that shows the branch", "regex lookaheads in plain words", "using the terminal to diff two folders"] },
  "ai-image-mj": { n: 22, link: "https://example.com/prompts/", things: [
    "a Midjourney prompt for paper cities", "--sref codes for soft clay renders", "a ChatGPT image prompt for product shots", "a Midjourney style that looks like felt", "AI avatars that keep the same face", "an sref for faded postcards"] },
  "career-growth": { n: 20, link: "https://example.com/career/", things: [
    "questions I ask in every interview", "how I got my first thousand followers", "a resume that fits on one page", "asking for a raise with numbers", "growing an audience by answering questions", "what hiring managers read first"] },
  "animations-motion": { n: 20, link: "https://example.com/motion/", things: [
    "a loader made of six dots", "a micro-interaction for a like button", "easing curves compared side by side", "a Lottie animation for empty carts", "a page transition like a folding map", "a Rive animation of a sleepy cat"] },
  "icons-assets": { n: 18, link: "https://example.com/icons/", things: [
    "300 free icons on one grid", "hand-drawn SVG arrows", "a 3D icon pack made in Blender", "weather icons in two weights", "an SVG set of tiny tools"] },
  "creative-coding": { n: 16, link: "https://example.com/toys/", things: [
    "a sketch where ink drops chase the cursor", "an ASCII clock in the browser", "a physics toy with jelly letters", "generative postcards from random walks", "a piano played by falling sand"] },
  "misc": { n: 15, things: [
    "my cat has opinions about my keyboard", "a sign that says only do not", "the bread came out shaped like a boot", "somebody parked a boat in the bus lane", "I asked for a quiet table and got the kitchen",
    "the lift music is live today", "my plant only grows when I am away", "found a glove for a sixth finger", "the pigeon paid for its ticket", "today the soup won", "a pancake with a better haircut than mine",
    "nobody told the snowman about June", "the printer and I are not speaking", "a queue for the queue", "my umbrella went home without me"] },
  "apple-hardware": { n: 14, link: "https://example.com/mac/", things: [
    "a stand that hides every cable behind the Mac", "macOS defaults worth changing on day one", "an iPhone case with a real lens cap", "a keyboard made from an old Mac", "what the new MacBook hinge feels like"] },
  "webgpu-shaders": { n: 11, link: "https://example.com/shaders/", things: [
    "a WebGPU shader that melts text", "a GLSL fragment shader for frosted panes", "a Metal shader that looks like oil", "rain on a window as one shader"] },
};

/** How people say it. Kept free of folder words, so the thing decides what a post is about. */
export const SAYINGS = [
  (t: string) => `${t}.`,
  (t: string) => `Saved this for later: ${t}.`,
  (t: string) => `Spent the evening on ${t}. Worth it.`,
  (t: string) => `This is ${t}, and it took one weekend.`,
  (t: string) => `How to get ${t}, step by step 🧵`,
  (t: string) => `Honestly the best thing I saw this week is ${t}.`,
  (t: string) => `Free for everyone: ${t}.`,
  (t: string) => `Second try at ${t}. Much better now.`,
];

/** Fills out the long posts. */
export const MORE = [
  "The first version was far too clever, so I threw it away and started from a blank page.", "What helped most was writing down the three things it had to do.",
  "I kept the names short and the defaults boring.", "It broke twice on real data, both times because of an empty list.", "If you try it, start with the smallest example and add one piece at a time.",
  "The numbers surprised me: most of the time went into the last tenth.", "Questions are welcome, and so are better ideas.", "Next up is a run with ten times as much.",
];

export const FIRST_NAMES = ["Abel", "Ada", "Alma", "Anouk", "Arlo", "Bea", "Bram", "Carla", "Cato", "Dario", "Demi", "Edda", "Elio", "Enzo", "Esme", "Faye", "Finn", "Gia", "Hana", "Hugo", "Ida", "Ilse", "Ines", "Iris", "Ivo", "Jana", "Jonas", "Juno", "Kaia", "Keano",
  "Lars", "Leif", "Lena", "Liv", "Luca", "Mads", "Maeve", "Milo", "Mira", "Nadia", "Nils", "Nora", "Odin", "Olga", "Otis", "Pia", "Priya", "Quinn", "Rafa", "Remy", "Rhea", "Rosa", "Saga", "Sami", "Sia", "Sven", "Tara", "Theo", "Tilda", "Tove", "Uma", "Vera", "Vito", "Wren", "Yara", "Yuki", "Zane", "Zora"];
